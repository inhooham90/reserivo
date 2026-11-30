"use client";

/**
 * Mona's reply text. Her prompt asks for plain text with "- " lists and no
 * Markdown, so this does exactly that much and no more: blank lines split
 * paragraphs, and runs of "- " lines become a real list. Anything else is
 * shown as typed, so a stray asterisk can never turn into markup. Safe while
 * the reply is still streaming: a half-written line just renders as text.
 */
export function MessageText({ text }: { text: string }) {
  return (
    <div data-component="MessageText" className="grid gap-2">
      {blocksOf(text).map((block, i) =>
        block.kind === "list" ? (
          <ul key={i} className="grid list-disc gap-1 pl-5 marker:text-muted-foreground">
            {block.items.map((item, j) => (
              <li key={j}>{item}</li>
            ))}
          </ul>
        ) : (
          <p key={i} className="whitespace-pre-wrap">
            {block.text}
          </p>
        ),
      )}
    </div>
  );
}

type Block = { kind: "paragraph"; text: string } | { kind: "list"; items: string[] };

function blocksOf(text: string): Block[] {
  const blocks: Block[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) blocks.push({ kind: "paragraph", text: paragraph.join("\n") });
    paragraph = [];
  };
  for (const line of text.split("\n")) {
    const bullet = /^\s*[-•]\s+(.*)$/.exec(line);
    if (bullet) {
      flush();
      const last = blocks.at(-1);
      if (last?.kind === "list") last.items.push(bullet[1]);
      else blocks.push({ kind: "list", items: [bullet[1]] });
    } else if (line.trim() === "") {
      flush();
    } else {
      paragraph.push(line);
    }
  }
  flush();
  return blocks;
}

/** Three dots while she works on a reply. Purely visual: the status line says it in words. */
export function TypingDots() {
  return (
    <span data-component="TypingDots" aria-hidden className="inline-flex h-5 items-center gap-1">
      {[0, 150, 300].map((delay) => (
        <span
          key={delay}
          className="size-1.5 animate-bounce rounded-full bg-muted-foreground motion-reduce:animate-none"
          style={{ animationDelay: `${delay}ms` }}
        />
      ))}
    </span>
  );
}
