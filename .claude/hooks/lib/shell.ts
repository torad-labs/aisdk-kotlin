/** POSIX shlex tokenization, without shell execution or variable expansion. */
export function shellSplit(text: string, punctuationChars: boolean | string = false, comments = false, whitespace = " \t\r\n"): string[] {
  const punctuation = punctuationChars === true ? "();<>|&" : punctuationChars || "";
  const tokens: string[] = [];
  let token = "", started = false, quote: "'" | '"' | null = null;
  const flush = () => { if (started) tokens.push(token); token = ""; started = false; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quote === "'") {
      if (c === "'") quote = null; else token += c;
      continue;
    }
    if (quote === '"') {
      if (c === '"') { quote = null; continue; }
      if (c === "\\") {
        if (++i >= text.length) throw new Error("No escaped character");
        const escaped = text[i]!;
        // Python shlex escapes only quote and backslash inside double quotes.
        if (escaped !== '"' && escaped !== "\\") token += "\\";
        token += escaped;
      } else token += c;
      continue;
    }
    if (whitespace.includes(c) && !punctuation.includes(c)) { flush(); continue; }
    if (comments && c === "#") { flush(); while (i < text.length && text[i] !== "\n") i++; i--; continue; }
    if (c === "'" || c === '"') { quote = c; started = true; continue; }
    if (c === "\\") {
      if (++i >= text.length) throw new Error("No escaped character");
      token += text[i]; started = true; continue;
    }
    if (punctuation.includes(c)) {
      flush();
      let group = c;
      while (i + 1 < text.length && punctuation.includes(text[i + 1]!)) group += text[++i];
      tokens.push(group); continue;
    }
    token += c; started = true;
  }
  if (quote) throw new Error("No closing quotation");
  flush();
  return tokens;
}
export function shellQuote(text: string): string {
  if (!text) return "''";
  if (/^[\w@%+=:,./-]+$/.test(text)) return text;
  return "'" + text.replace(/'/g, "'\"'\"'") + "'";
}
