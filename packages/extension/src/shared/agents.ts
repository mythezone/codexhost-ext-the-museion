export type AgentModel = { id: string; serviceTier?: "priority" | "ultrafast" };
export type CatalogModel = {
  ref: AgentModel;
  fastModel: AgentModel | null;
  label: string;
  resolvedModelLabel: string;
  supportedThinkingOptionIds: string[] | null;
};
export type Agent = {
  id: string;
  label: string;
  section: "main" | "delegation" | "more" | "auto";
  configuredForDelegation: boolean;
  status: "ready" | "unavailable" | "error" | "notInstalled";
  statusMessage: string;
  defaultModel: AgentModel | null;
  defaultThinking: string;
  defaultThinkingLabel: string;
  models: CatalogModel[];
  thinkingOptions: { id: string; label: string }[];
};

export function modelKey(ref?: AgentModel | string | null) {
  return typeof ref === "string"
    ? ref
    : ref
      ? ref.id + (ref.serviceTier ? " · " + ref.serviceTier : "")
      : "";
}

export function modelEntry(models: CatalogModel[], ref?: AgentModel | null) {
  return (
    ref &&
    models.find(
      (m) =>
        modelKey(m.ref) === modelKey(ref) ||
        modelKey(m.fastModel) === modelKey(ref),
    )
  );
}

export function modelLabel(
  agent: Pick<Agent, "models">,
  ref: AgentModel | null,
) {
  if (!ref) return "Default";
  const entry = modelEntry(agent.models, ref);
  const base =
    entry?.resolvedModelLabel && entry.label === "Default (recommended)"
      ? "Default"
      : entry?.label || ref.id;
  const resolved = entry?.resolvedModelLabel;
  const speed =
    ref.serviceTier === "ultrafast" || ref.id.endsWith("~ultrafast")
      ? " · Ultrafast"
      : ref.serviceTier === "priority" ||
          ref.id.endsWith("~fast") ||
          (entry?.fastModel && modelKey(entry.fastModel) === modelKey(ref))
        ? " · Fast"
        : "";
  return (
    base + (resolved && resolved !== base ? " (" + resolved + ")" : "") + speed
  );
}

export function thinkingLabel(
  id: string,
  options: Agent["thinkingOptions"] = [],
) {
  const label = options.find((o) => o.id === id)?.label;
  if (label && label !== id) return label;
  if (!id) return "Auto";
  return label || id;
}

export function thinkingFor(agent: Agent, ref: AgentModel | null) {
  const ids = modelEntry(
    agent.models,
    ref ?? agent.defaultModel,
  )?.supportedThinkingOptionIds;
  const options = ids
    ? [...new Set(ids)].map((id) => ({
        id,
        label: thinkingLabel(id, agent.thinkingOptions),
      }))
    : agent.thinkingOptions;
  const labels = new Set<string>();
  if (ids) return options;
  return options.filter((o) => {
    if (labels.has(o.label)) return false;
    labels.add(o.label);
    return true;
  });
}

export function pickSeatDefaults(
  agents: Agent[],
  profile: "fast" | "reasoning",
): { harnessId: string; model: AgentModel | null; thinking: string } {
  const ready = agents.filter((a) => a.status === "ready");
  const primary = ready[0] ?? agents[0];
  if (!primary) return { harnessId: "codex", model: null, thinking: "" };
  if (profile === "fast") {
    const fastCandidate =
      primary.models.find((m) => m.fastModel)?.fastModel ??
      primary.models.find(
        (m) =>
          m.ref.id.includes("fast") ||
          m.ref.id.includes("flash") ||
          m.ref.id.includes("haiku") ||
          m.ref.id.includes("mini"),
      )?.ref ??
      primary.defaultModel;
    const lowThinking =
      thinkingFor(primary, fastCandidate).find((t) =>
        ["low", "medium"].includes(t.id),
      )?.id ?? primary.defaultThinking;
    return {
      harnessId: primary.id,
      model: fastCandidate,
      thinking: lowThinking,
    };
  }
  const strongThinking =
    thinkingFor(primary, primary.defaultModel).find((t) =>
      ["high", "xhigh"].includes(t.id),
    )?.id ?? primary.defaultThinking;
  return {
    harnessId: primary.id,
    model: primary.defaultModel,
    thinking: strongThinking,
  };
}
