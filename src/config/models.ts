import { cliMessages } from "../messages.js";

/** Etiquetas de issue que eligen el modelo del agente para esa tarea (D10). */
export const MODEL_LABELS: Record<string, string> = {
  "model:opus": "claude-opus-5-5",
  "model:sonnet": "claude-sonnet-5-5",
};

/** Modelo de la primera etiqueta `model:*` conocida, o el predeterminado. */
export function selectModel(
  labels: readonly string[],
  defaultModel: string,
  warn: (message: string) => void = () => {},
): string {
  for (const label of labels) {
    if (!label.startsWith("model:")) continue;
    const model = MODEL_LABELS[label];
    if (model) return model;
    warn(cliMessages().config.unknownModelLabel(label));
  }
  return defaultModel;
}
