import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createLockfLocker,
  createSlots,
  formatSlots,
  slotOwners,
  waitForSlot,
  type Locker,
  type SlotOwner,
} from "../../src/sandbox/slots.js";

const owner: SlotOwner = { repo: "edcilo/docker-sandbox-test", issue: 12, pid: 4242, startedAt: "2026-10-16T10:00:00.000Z" };

/** Locker en memoria: un archivo está tomado mientras su lock no se suelte. */
function fakeLocker(initiallyBusy: string[] = []) {
  const held = new Set(initiallyBusy);
  const locker: Locker = {
    tryLock: vi.fn(async (file: string) => {
      if (held.has(file)) return undefined;
      held.add(file);
      return { release: async () => void held.delete(file) };
    }),
    isLocked: vi.fn(async (file: string) => held.has(file)),
  };
  return { locker, held };
}

let dir: string;
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("createSlots", () => {
  it("toma el primer lugar libre y escribe quién lo ocupa", async () => {
    dir = await mkdtemp(join(tmpdir(), "slots-"));
    const { locker } = fakeLocker([join(dir, "slot-1")]);
    const slots = createSlots({ dir, max: 2, locker });

    const lease = await slots.tryAcquire(owner);

    expect(lease?.index).toBe(2);
    expect(JSON.parse(await readFile(join(dir, "slot-2.json"), "utf8"))).toEqual(owner);
  });

  it("devuelve undefined si todos los lugares están ocupados", async () => {
    dir = await mkdtemp(join(tmpdir(), "slots-"));
    const { locker } = fakeLocker([join(dir, "slot-1"), join(dir, "slot-2")]);

    await expect(createSlots({ dir, max: 2, locker }).tryAcquire(owner)).resolves.toBeUndefined();
  });

  it("al soltar, borra el archivo informativo y libera el lock", async () => {
    dir = await mkdtemp(join(tmpdir(), "slots-"));
    const { locker, held } = fakeLocker();
    const lease = (await createSlots({ dir, max: 2, locker }).tryAcquire(owner))!;

    await lease.release();

    expect(held.size).toBe(0);
    expect(existsSync(join(dir, "slot-1.json"))).toBe(false);
    await expect(lease.release()).resolves.toBeUndefined();
  });

  it("status decide por el lock, no por el archivo, y muestra el dueño si está ocupado", async () => {
    dir = await mkdtemp(join(tmpdir(), "slots-"));
    const { locker } = fakeLocker();
    const slots = createSlots({ dir, max: 3, locker });
    const lease = (await slots.tryAcquire(owner))!;
    await slots.tryAcquire({ ...owner, issue: 13 });
    // Un archivo huérfano (proceso muerto) en un lugar libre no lo marca como ocupado.
    await lease.release();
    await (await import("node:fs/promises")).writeFile(join(dir, "slot-3.json"), JSON.stringify(owner));

    await expect(slots.status()).resolves.toEqual([
      { index: 1, busy: false },
      { index: 2, busy: true, owner: { ...owner, issue: 13 } },
      { index: 3, busy: false },
    ]);
  });

  it("un archivo informativo dañado no impide ver el lugar ocupado", async () => {
    dir = await mkdtemp(join(tmpdir(), "slots-"));
    const { locker } = fakeLocker();
    const slots = createSlots({ dir, max: 1, locker });
    await slots.tryAcquire(owner);
    await (await import("node:fs/promises")).writeFile(join(dir, "slot-1.json"), "{dañado");

    await expect(slots.status()).resolves.toEqual([{ index: 1, busy: true }]);
  });
});

describe("waitForSlot", () => {
  it("si hay lugar, no espera ni avisa", async () => {
    const lease = { index: 1, release: async () => {} };
    const slots = { tryAcquire: vi.fn(async () => lease), status: vi.fn() };
    const onWait = vi.fn();

    await expect(waitForSlot(slots, owner, { waitMs: 60_000, pollMs: 15_000, now: () => 0, sleep: vi.fn(), onWait })).resolves.toBe(lease);
    expect(onWait).not.toHaveBeenCalled();
  });

  it("avisa una vez y reintenta cada pollMs hasta conseguir lugar", async () => {
    const lease = { index: 2, release: async () => {} };
    let clock = 0;
    const slots = {
      tryAcquire: vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockResolvedValueOnce(lease),
      status: vi.fn(),
    };
    const sleep = vi.fn(async (ms: number) => void (clock += ms));
    const onWait = vi.fn(async () => {});

    const result = await waitForSlot(slots, owner, { waitMs: 60_000, pollMs: 15_000, now: () => clock, sleep, onWait });

    expect(result).toBe(lease);
    expect(onWait).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(15_000);
  });

  it("devuelve undefined al agotar la espera", async () => {
    let clock = 0;
    const slots = { tryAcquire: vi.fn(async () => undefined), status: vi.fn() };
    const sleep = vi.fn(async (ms: number) => void (clock += ms));

    const result = await waitForSlot(slots, owner, { waitMs: 60_000, pollMs: 15_000, now: () => clock, sleep, onWait: async () => {} });

    expect(result).toBeUndefined();
    // Intentos en 0, 15, 30, 45 y 60 s.
    expect(slots.tryAcquire).toHaveBeenCalledTimes(5);
  });

  it("un fallo del aviso no impide seguir esperando", async () => {
    const lease = { index: 1, release: async () => {} };
    const slots = { tryAcquire: vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(lease), status: vi.fn() };

    const result = await waitForSlot(slots, owner, {
      waitMs: 60_000,
      pollMs: 15_000,
      now: () => 0,
      sleep: async () => {},
      onWait: async () => {
        throw new Error("GitHub caído");
      },
    });

    expect(result).toBe(lease);
  });
});

describe("formatSlots", () => {
  it("muestra cada lugar libre u ocupado con su repo e issue", () => {
    expect(
      formatSlots([
        { index: 1, busy: true, owner },
        { index: 2, busy: false },
        { index: 3, busy: true },
      ]),
    ).toEqual(["1: edcilo/docker-sandbox-test #12 (desde 2026-10-16T10:00:00.000Z)", "2: libre", "3: ocupado"]);
  });
});

describe.runIf(process.platform === "darwin" && existsSync("/usr/bin/lockf"))("createLockfLocker (lockf real)", () => {
  it("un lock tomado bloquea a otros hasta soltarse", async () => {
    dir = await mkdtemp(join(tmpdir(), "lockf-"));
    const locker = createLockfLocker();
    const file = join(dir, "slot-1");

    const first = await locker.tryLock(file);
    expect(first).toBeDefined();
    await expect(locker.tryLock(file)).resolves.toBeUndefined();
    await expect(locker.isLocked(file)).resolves.toBe(true);

    await first!.release();
    await expect(locker.isLocked(file)).resolves.toBe(false);
    const again = await locker.tryLock(file);
    expect(again).toBeDefined();
    await again!.release();
  });

  it("un archivo que nunca se tomó está libre", async () => {
    dir = await mkdtemp(join(tmpdir(), "lockf-"));

    await expect(createLockfLocker().isLocked(join(dir, "slot-9"))).resolves.toBe(false);
  });
});

describe("slotOwners", () => {
  it("revisa los lugares que existen en la carpeta (sin conocer el máximo) y devuelve quién ocupa los tomados", async () => {
    dir = await mkdtemp(join(tmpdir(), "slots-"));
    const { locker } = fakeLocker();
    const slots = createSlots({ dir, max: 3, locker });
    const first = (await slots.tryAcquire(owner))!;
    const other = { ...owner, issue: 13 };
    await slots.tryAcquire(other);
    const third = (await slots.tryAcquire({ ...owner, issue: 14 }))!;
    await first.release();
    await third.release();

    await expect(slotOwners(dir, locker)).resolves.toEqual([other]);
  });

  it("sin carpeta no hay nadie", async () => {
    await expect(slotOwners(join(tmpdir(), "no-existe-slots"), fakeLocker().locker)).resolves.toEqual([]);
  });
});
