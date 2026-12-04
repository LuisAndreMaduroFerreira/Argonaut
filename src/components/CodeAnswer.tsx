import { useRef, type KeyboardEvent } from "react";

interface CodeAnswerProps {
  value: string;
  language: string;
  disabled: boolean;
  onChange: (value: string) => void;
  // Ctrl+Enter: Enter itself starts a new line here.
  onSubmit: () => void;
}

const INDENT = "    ";

// Text edits go through insertText so Ctrl+Z undoes them like typing.
function insert(text: string) {
  document.execCommand("insertText", false, text);
}

// Where the caret's line starts, and that line's leading spaces.
function currentLine(area: HTMLTextAreaElement) {
  const start = area.value.lastIndexOf("\n", area.selectionStart - 1) + 1;
  const indent = /^[ \t]*/.exec(area.value.slice(start))![0];
  return { start, indent };
}

// A code editor for a test answer: monospace, Tab indents, Enter keeps the line's indent (one
// more after an opening bracket), Ctrl+Enter checks. Esc, then Tab, leaves the editor, so the
// keyboard never gets stuck in it.
export function CodeAnswer({ value, language, disabled, onChange, onSubmit }: CodeAnswerProps) {
  const releaseTab = useRef(false);
  const lines = Math.min(24, Math.max(8, value.split("\n").length + 2));

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const area = event.currentTarget;
    if (event.key === "Escape") {
      releaseTab.current = true;
      return;
    }
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      onSubmit();
      return;
    }
    if (event.key === "Tab" && !releaseTab.current) {
      event.preventDefault();
      const { start, indent } = currentLine(area);
      if (!event.shiftKey) {
        insert(INDENT);
        return;
      }
      const remove = Math.min(indent.length, INDENT.length);
      if (remove === 0) return;
      const caret = area.selectionStart;
      area.setSelectionRange(start, start + remove);
      insert("");
      const back = Math.max(start, caret - remove);
      area.setSelectionRange(back, back);
      return;
    }
    releaseTab.current = false;
    if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      const { indent } = currentLine(area);
      const before = area.value.slice(0, area.selectionStart).trimEnd();
      const opens = /[{([]$/.test(before);
      insert(`\n${indent}${opens ? INDENT : ""}`);
    }
  };

  return (
    <textarea
      className="code-answer"
      value={value}
      rows={lines}
      onChange={(event) => onChange(event.target.value)}
      onKeyDown={onKeyDown}
      disabled={disabled}
      aria-label={`Your answer, in ${language}`}
      placeholder={`Write your ${language} here`}
      autoComplete="off"
      autoCapitalize="off"
      spellCheck={false}
      wrap="off"
      autoFocus
    />
  );
}
