import { useEffect, useState } from "react";
import { Save, X } from "lucide-react";
import type { Locale, MeetingPreset } from "../shared/types";
import { translate } from "../shared/i18n";

export function PresetEditorModal({
  open,
  locale,
  presets,
  onClose,
  onSave,
}: {
  open: boolean;
  locale: Locale;
  presets: MeetingPreset[];
  onClose: () => void;
  onSave: (preset: MeetingPreset) => Promise<void>;
}) {
  const l = (en: string, zh: string) => translate(locale, en, zh);
  const [selectedId, setSelectedId] = useState(presets[0]?.id ?? "lab-meeting");
  const [draft, setDraft] = useState<MeetingPreset | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const found = presets.find((p) => p.id === selectedId) ?? presets[0];
    if (found) setDraft(JSON.parse(JSON.stringify(found)) as MeetingPreset);
  }, [open, selectedId, presets]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open || !draft) return null;

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="modal-card wide"
        role="dialog"
        aria-modal="true"
        aria-label={l("Meeting Presets & Agent Roles", "会议预设与席位定制")}
      >
        <div className="dialog-in">
        <div className="dialog-head">
          <h2>{l("Meeting Presets & Agent Roles", "会议预设与席位定制")}</h2>
          <button type="button" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div className="tools">
          {presets.map((p) => (
            <button
              key={p.id}
              type="button"
              className={selectedId === p.id ? "primary" : ""}
              onClick={() => setSelectedId(p.id)}
            >
              {p.label[locale]}
            </button>
          ))}
        </div>

        <p className="muted" style={{ marginBottom: 10 }}>
          {draft.description[locale]}
        </p>

        <label className="check">
          <input
            type="checkbox"
            checked={draft.nudge.enabled}
            onChange={(e) =>
              setDraft({
                ...draft,
                nudge: { ...draft.nudge, enabled: e.target.checked },
              })
            }
          />
          {l(
            "Enable non-intrusive HUD question nudge (4 min cooldown)",
            "允许会中单行轻量问题轻推（静默停顿后出现，冷却 4 分钟）",
          )}
        </label>

        {draft.roles.map((role, idx) => (
          <div key={role.id} className="panel" style={{ padding: 12, marginTop: 10 }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
              <strong>
                {role.name[locale]} ({role.id})
              </strong>
              <select
                value={role.modelProfile}
                onChange={(e) => {
                  const next = [...draft.roles];
                  next[idx] = {
                    ...role,
                    modelProfile: e.target.value as "fast" | "reasoning",
                  };
                  setDraft({ ...draft, roles: next });
                }}
              >
                <option value="fast">{l("Fast Model (Hot Path)", "快模型（实时热路径）")}</option>
                <option value="reasoning">{l("Reasoning Model (On-demand)", "强推理模型（按需/会后）")}</option>
              </select>
            </div>
            <div className="small muted" style={{ marginBlock: 4 }}>
              {l("Triggers", "触发时机")}: {role.triggers.join(", ")}
            </div>
            <div className="form-field" style={{ margin: "6px 0 0" }}>
              <textarea
                rows={3}
                value={role.prompt}
                onChange={(e) => {
                  const next = [...draft.roles];
                  next[idx] = { ...role, prompt: e.target.value };
                  setDraft({ ...draft, roles: next });
                }}
              />
            </div>
          </div>
        ))}

        <div className="dialog-foot">
          <button type="button" onClick={onClose}>
            {l("Cancel", "取消")}
          </button>
          <button
            type="button"
            className="primary"
            disabled={saving}
            onClick={async () => {
              setSaving(true);
              try {
                await onSave(draft);
                onClose();
              } finally {
                setSaving(false);
              }
            }}
          >
            <Save size={15} />
            {l("Save Preset", "保存预设修改")}
          </button>
        </div>
        </div>
      </div>
    </div>
  );
}
