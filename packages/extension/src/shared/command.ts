export type ParsedMuseionCommand = {
  raw: string;
  prompt: string;
  presetId?: string;
  mic?: boolean;
  keepAudio?: boolean;
  custom: boolean;
  immediate?: boolean;
};

export type MuseionCommandPrefix = {
  prompt: string;
  token: string;
  start: number;
  end: number;
  position: "leading" | "trailing";
};

const leadingCommand = /^\s*[/／]museion(?=$|[\s\u00A0])([\s\S]*)$/i;
const trailingCommand =
  /^([\s\S]+?)(?:([\s\u00A0]+|(?<=[。！？?!]))[/／]|(／))museion((?:[\s\u00A0]+--(?:lab|group|talk|academic|lecture|course|training|notice|mic|record|custom|now|go|组会|报告|学术|听课|培训|通知))*)\s*$/i;
const leadingPrefix = /^(\s*)([/／][a-z]*)$/i;
const trailingPrefix =
  /^([\s\S]+?)(?:([\s\u00A0]+|(?<=[。！？?!]))([/／][a-z]*)|(／[a-z]*))$/i;
const flagToken =
  /^--(lab|group|talk|academic|lecture|course|training|notice|mic|record|custom|now|go|组会|报告|学术|听课|培训|通知)(?=$|[\s\u00A0])([\s\S]*)$/i;

function parseFlags(input: string): {
  rest: string;
  presetId?: string;
  mic?: boolean;
  keepAudio?: boolean;
  custom: boolean;
  immediate: boolean;
} {
  let rest = input.trim();
  let presetId: string | undefined;
  let mic: boolean | undefined;
  let keepAudio: boolean | undefined;
  let custom = false;
  let immediate = false;

  while (rest.startsWith("--")) {
    const flag = flagToken.exec(rest);
    if (!flag) break;
    const name = flag[1].toLowerCase();
    rest = (flag[2] ?? "").trim();
    if (name === "lab" || name === "group" || name === "组会") presetId = "lab-meeting";
    else if (name === "talk" || name === "academic" || name === "报告" || name === "学术")
      presetId = "academic-talk";
    else if (name === "lecture" || name === "course" || name === "听课")
      presetId = "lecture";
    else if (
      name === "training" ||
      name === "notice" ||
      name === "培训" ||
      name === "通知"
    )
      presetId = "training-notice";
    else if (name === "mic") mic = true;
    else if (name === "record") keepAudio = true;
    else if (name === "custom") custom = true;
    else if (name === "now" || name === "go") immediate = true;
  }

  return { rest, presetId, mic, keepAudio, custom, immediate };
}

export function extractMuseionCommandPrefix(
  text: string,
): MuseionCommandPrefix | null {
  const lead = leadingPrefix.exec(text);
  if (lead) {
    const token = lead[2];
    const norm = token.replace(/^／/, "/").toLowerCase();
    if (norm.length > 0 && "/museion".startsWith(norm)) {
      return {
        prompt: "",
        token,
        start: lead[1].length,
        end: text.length,
        position: "leading",
      };
    }
    return null;
  }

  const trimmedEnd = text.replace(/[\s\u00A0]+$/, "");
  if (trimmedEnd.length !== text.length) return null;

  const trail = trailingPrefix.exec(text);
  if (!trail) return null;
  const prompt = trail[1].trim();
  const token = trail[3] || trail[4] || "";
  if (!prompt || !token) return null;
  const norm = token.replace(/^／/, "/").toLowerCase();
  if (!norm || !"/museion".startsWith(norm)) return null;
  return {
    prompt,
    token,
    start: text.length - token.length,
    end: text.length,
    position: "trailing",
  };
}

export function parseMuseionCommand(
  text: string,
): ParsedMuseionCommand | null {
  const lead = leadingCommand.exec(text);
  if (lead) {
    const flags = parseFlags(lead[1] ?? "");
    return {
      raw: text.trim(),
      prompt: flags.rest,
      ...(flags.presetId ? { presetId: flags.presetId } : {}),
      ...(flags.mic ? { mic: true } : {}),
      ...(flags.keepAudio ? { keepAudio: true } : {}),
      custom: flags.custom,
      ...(flags.immediate ? { immediate: true } : {}),
    };
  }

  const trail = trailingCommand.exec(text);
  if (trail) {
    const prompt = (trail[1] ?? "").trim();
    const flags = parseFlags(trail[4] ?? "");
    if (flags.rest) return null;
    return {
      raw: text.trim(),
      prompt,
      ...(flags.presetId ? { presetId: flags.presetId } : {}),
      ...(flags.mic ? { mic: true } : {}),
      ...(flags.keepAudio ? { keepAudio: true } : {}),
      custom: flags.custom,
      ...(flags.immediate ? { immediate: true } : {}),
    };
  }

  return null;
}
