import { spawn } from "node:child_process";
import { access, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { cliMessages } from "../messages.js";

/** Quién ocupa un lugar; se guarda en `slot-<i>.json` solo para mostrarlo. */
export interface SlotOwner {
  repo: string;
  issue: number;
  pid: number;
  startedAt: string;
}

export interface SlotLease {
  index: number;
  /** Suelta el lugar; se puede llamar más de una vez. */
  release(): Promise<void>;
}

export interface SlotStatus {
  index: number;
  busy: boolean;
  owner?: SlotOwner;
}

export interface Slots {
  /** Toma el primer lugar libre, sin esperar; undefined si todos están ocupados. */
  tryAcquire(owner: SlotOwner): Promise<SlotLease | undefined>;
  status(): Promise<SlotStatus[]>;
}

export interface HeldLock {
  release(): Promise<void>;
}

/** Locks de archivo que retiene el kernel: se liberan solos si el proceso muere. */
export interface Locker {
  /** Toma el lock sin esperar; undefined si otro proceso lo tiene. */
  tryLock(file: string): Promise<HeldLock | undefined>;
  isLocked(file: string): Promise<boolean>;
}

/**
 * Límite global de agentes en la Mac: `max` lugares (`<dir>/slot-<i>`), cada uno un lock de
 * `lockf`. El archivo `slot-<i>.json` es informativo; si un lugar está ocupado lo decide el lock.
 */
export function createSlots({ dir, max, locker }: { dir: string; max: number; locker: Locker }): Slots {
  const lockFile = (index: number) => join(dir, `slot-${index}`);
  const ownerFile = (index: number) => join(dir, `slot-${index}.json`);

  return {
    async tryAcquire(owner) {
      await mkdir(dir, { recursive: true });
      for (let index = 1; index <= max; index++) {
        const lock = await locker.tryLock(lockFile(index));
        if (!lock) continue;
        await writeFile(ownerFile(index), `${JSON.stringify(owner)}\n`).catch(() => undefined);
        let released = false;
        return {
          index,
          async release() {
            if (released) return;
            released = true;
            await rm(ownerFile(index), { force: true }).catch(() => undefined);
            await lock.release();
          },
        };
      }
      return undefined;
    },

    async status() {
      const result: SlotStatus[] = [];
      for (let index = 1; index <= max; index++) {
        const busy = await locker.isLocked(lockFile(index));
        const owner = busy ? await readOwner(ownerFile(index)) : undefined;
        result.push({ index, busy, ...(owner ? { owner } : {}) });
      }
      return result;
    },
  };
}

async function readOwner(file: string): Promise<SlotOwner | undefined> {
  try {
    const data = JSON.parse(await readFile(file, "utf8")) as Partial<SlotOwner>;
    return typeof data.repo === "string" && typeof data.issue === "number" ? (data as SlotOwner) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Quién ocupa cada lugar, sin conocer el máximo configurado: revisa los `slot-<i>` (o `slot-<i>.json`) que existen
 * (para `progress`, que no carga la configuración del repo).
 */
export async function slotOwners(dir: string, locker: Locker): Promise<SlotOwner[]> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const max = Math.max(0, ...names.map((name) => Number(/^slot-(\d+)(?:\.json)?$/.exec(name)?.[1] ?? 0)));
  const status = await createSlots({ dir, max, locker }).status();
  return status.flatMap(({ owner }) => (owner ? [owner] : []));
}

export interface WaitOptions {
  waitMs: number;
  pollMs: number;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** Se llama una vez, la primera vez que no hay lugar (p. ej. para comentar en el issue). */
  onWait(): Promise<void>;
}

/** Toma un lugar; si no hay, avisa y reintenta cada `pollMs` hasta `waitMs`. */
export async function waitForSlot(
  slots: Pick<Slots, "tryAcquire">,
  owner: SlotOwner,
  { waitMs, pollMs, now, sleep, onWait }: WaitOptions,
): Promise<SlotLease | undefined> {
  const deadline = now() + waitMs;
  let warned = false;
  for (;;) {
    const lease = await slots.tryAcquire(owner);
    if (lease) return lease;
    if (!warned) {
      warned = true;
      // El aviso es informativo: si falla, se sigue esperando.
      await onWait().catch(() => undefined);
    }
    if (now() >= deadline) return undefined;
    await sleep(Math.min(pollMs, Math.max(0, deadline - now())));
  }
}

export function formatSlots(slots: SlotStatus[]): string[] {
  const m = cliMessages().status;
  return slots.map(({ index, busy, owner }) => {
    if (!busy) return `${index}: ${m.free}`;
    return owner ? `${index}: ${owner.repo} #${owner.issue} (${m.since(owner.startedAt)})` : `${index}: ${m.busy}`;
  });
}

const LOCKF = "/usr/bin/lockf";
/** Código de `lockf -t 0` cuando el lock lo tiene otro proceso (EX_TEMPFAIL). */
const LOCK_BUSY = 75;
const LOCKED_SIGNAL = "locked";

/**
 * Locks con `lockf` (flock). Mientras se retiene, `lockf` ejecuta un `cat` que lee el stdin
 * de este proceso: al soltarlo, o si este proceso muere, `cat` recibe EOF, `lockf` termina y el
 * kernel libera el lock sin ninguna limpieza.
 */
export function createLockfLocker(): Locker {
  return {
    tryLock(file) {
      return new Promise((resolve, reject) => {
        const child = spawn(
          LOCKF,
          ["-k", "-s", "-t", "0", file, "/bin/sh", "-c", `echo ${LOCKED_SIGNAL}; exec cat`],
          { stdio: ["pipe", "pipe", "ignore"] },
        );
        const exited = new Promise<void>((done) => child.once("exit", () => done()));
        let acquired = false;
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => {
          if (acquired || !chunk.includes(LOCKED_SIGNAL)) return;
          acquired = true;
          resolve({
            async release() {
              if (child.exitCode === null && child.signalCode === null) {
                child.stdin.end();
                await exited;
              }
            },
          });
        });
        child.once("error", reject);
        child.once("exit", (code) => {
          if (acquired) return;
          if (code === LOCK_BUSY) resolve(undefined);
          else reject(new Error(cliMessages().sandbox.lockTake(code, file)));
        });
      });
    },

    async isLocked(file) {
      // Un lugar que nunca se tomó está libre (y la sonda no crea su archivo).
      if (!(await access(file).then(() => true, () => false))) return false;
      return new Promise((resolve, reject) => {
        const child = spawn(LOCKF, ["-k", "-s", "-t", "0", file, "/usr/bin/true"], { stdio: "ignore" });
        child.once("error", reject);
        child.once("exit", (code) => {
          if (code === 0) resolve(false);
          else if (code === LOCK_BUSY) resolve(true);
          else reject(new Error(cliMessages().sandbox.lockCheck(code, file)));
        });
      });
    },
  };
}
