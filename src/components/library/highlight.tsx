/**
 * The snippet's matched words. FTS marks them (\u0002…\u0003), stemmed forms and a
 * half-typed last word included; typed words are the fallback for an unmarked snippet.
 */
export function Highlight({ text, words }: { text: string; words: string[] }) {
  const marked = text.includes("\u0002");
  if (!marked && !words.length) return <>{text}</>;
  const parts = marked ? text.split(/\u0002|\u0003/) : text.split(new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi"));
  return (
    <>
      {parts.map((part, i) =>
        i % 2 ? (
          <span key={i} className="font-semibold text-foreground">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}
