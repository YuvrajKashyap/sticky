"use client";


export function HighlightText({ text, query }: { text: string; query: string }) {
  if (!query) {
    return <>{text}</>;
  }

  const normalizedText = text.toLowerCase();
  const segments: Array<{ text: string; highlighted: boolean }> = [];
  let cursor = 0;
  let matchIndex = normalizedText.indexOf(query);

  while (matchIndex !== -1) {
    if (matchIndex > cursor) {
      segments.push({ text: text.slice(cursor, matchIndex), highlighted: false });
    }

    segments.push({
      text: text.slice(matchIndex, matchIndex + query.length),
      highlighted: true,
    });
    cursor = matchIndex + query.length;
    matchIndex = normalizedText.indexOf(query, cursor);
  }

  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor), highlighted: false });
  }

  return (
    <>
      {segments.map((segment, index) =>
        segment.highlighted ? (
          <mark className="find-highlight" key={`${segment.text}-${index}`}>
            {segment.text}
          </mark>
        ) : (
          <span key={`${segment.text}-${index}`}>{segment.text}</span>
        ),
      )}
    </>
  );
}
