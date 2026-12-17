import { createContext, Fragment, memo, useContext, useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import Markdown, { defaultUrlTransform, type Components, type ExtraProps, type UrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { isFromAnotherSite, siteOf, useExternalImagesBlocked } from "./external-images.ts";
import { isLocalImagePath, localImageUrl } from "../shared/images.ts";
import { hints } from "./hints.ts";
import { t } from "./i18n/index.ts";
import { openFile } from "./open-file.ts";
import { fileLinkPath, looksLikeFilePath } from "../shared/file-paths.ts";
import { highlightCode } from "./highlight.ts";
import { blocksOfMessage, linesOfInlines, type Block, type Inline, type LineInline, type Mark } from "../shared/slack-markdown.ts";
import { textAroundMentions, type RoomMention } from "../shared/room-mentions.ts";
import type { HarnessId } from "../shared/model.ts";
import { textAroundReferences, type RoomReference, type RoomReferenceKind } from "../shared/room-references.ts";
import { splitCustomEmojiTokens } from "../shared/emojis.ts";
import type { RoomCustomEmoji } from "../shared/room-emojis.ts";
import { LineIcon } from "./LineIcon.tsx";
import { EditInEditorButton } from "./EditInEditor.tsx";
import { roomEmojiAddress } from "./room-emojis.ts";

/** How long a Copy button says it copied, or couldn't. */
export const COPY_OUTCOME_SHOWN_MS = 1_500;

/** The block's text as written: markdown ends a code block's last line with a line break the author did not write. */
const codeIn = (block: HTMLPreElement | null) => (block?.textContent ?? "").replace(/\n$/, "");

const InsideCodeBlock = createContext(false);

/** The conversation whose files the agent's paths in a text name, or null where there is none to open them in. */
const FilesOfConversation = createContext<string | null>(null);

/** An agent a room message tags, by the name it goes by in the room, which its tag shows in the colour of its harness. */
export interface AgentTagRead {
  agentId: string;
  written: string;
  harness: HarnessId | undefined;
}

/** The people a room message tags, as the host found them, the agents it tags, and who reads it: each tag stands out, the reader's own the most. */
export interface MentionsRead {
  mentions: RoomMention[];
  agents: AgentTagRead[];
  you: string | null;
}

type TagRead = RoomMention | AgentTagRead;

/** Agents first, as a room has few of them, so a message's tags of people can't crowd its agents out. */
const tagsRead = ({ agents, mentions }: MentionsRead): TagRead[] => [...agents, ...mentions];

const taggedAnyone = (read: MentionsRead) => read.agents.length > 0 || read.mentions.length > 0;

export const MentionsOfMessage = createContext<MentionsRead | null>(null);

/** Custom uploaded emojis of the room being rendered, available to messages, reactions, and composers inside it. */
export interface RoomCustomEmojisProvided {
  roomId: string;
  byName: ReadonlyMap<string, RoomCustomEmoji>;
  list: readonly RoomCustomEmoji[];
  owns: boolean;
}

export const RoomCustomEmojisContext = createContext<RoomCustomEmojisProvided | null>(null);

export interface RoomReferenceMeta {
  label: string;
  hint: string;
}

/** Room message and thread links (`#118`, `thread #118`) available while rendering messages inside a room. */
export interface RoomReferencesProvided {
  hasMessage: (seq: number) => boolean;
  hasThread: (seq: number) => boolean;
  describe: (ref: RoomReference) => RoomReferenceMeta | null;
  onJump: (ref: RoomReference) => void;
}

export const RoomReferencesContext = createContext<RoomReferencesProvided | null>(null);

const mentionClasses = (tag: TagRead, you: string | null) =>
  "agentId" in tag ? ["room-mention", "agent", `agent-${tag.harness ?? "gone"}`] : ["room-mention", ...(tag.personId === you ? ["you"] : [])];

function RoomReferenceChip({ kind, seq, text }: { kind: RoomReferenceKind; seq: number; text: string }) {
  const roomRefs = useContext(RoomReferencesContext);
  if (!roomRefs) return text;
  const ref: RoomReference = { kind, seq, text };
  const meta = roomRefs.describe(ref);
  if (!meta) return text;
  return (
    <button
      type="button"
      className={`room-ref-link${kind === "thread" ? " room-ref-thread" : ""}`}
      data-room-ref-kind={kind}
      data-room-ref-seq={seq}
      aria-label={meta.label}
      data-hint={meta.hint}
      onClick={() => roomRefs.onJump(ref)}
    >
      {kind === "thread" && <LineIcon shape="thread" />}
      <span>{text}</span>
    </button>
  );
}

function TextWithCustomEmojis({ text }: { text: string }) {
  const roomEmojis = useContext(RoomCustomEmojisContext);
  if (!roomEmojis || roomEmojis.byName.size === 0) return text;
  const pieces = splitCustomEmojiTokens(text, roomEmojis.byName);
  if (pieces.length === 1 && pieces[0]!.kind === "text") return text;
  return pieces.map((piece, index) =>
    piece.kind === "emoji" ? (
      <img
        key={index}
        className="inline-custom-emoji"
        src={roomEmojiAddress(roomEmojis.roomId, piece.emoji.id)}
        alt={`:${piece.emoji.name}:`}
        title={`:${piece.emoji.name}:`}
      />
    ) : (
      <Fragment key={index}>{piece.text}</Fragment>
    ),
  );
}

function TextWithReferences({ text }: { text: string }) {
  const roomRefs = useContext(RoomReferencesContext);
  if (!roomRefs) return <TextWithCustomEmojis text={text} />;
  const pieces = textAroundReferences(text, roomRefs.hasMessage, roomRefs.hasThread);
  if (pieces.length === 1 && !pieces[0]!.reference) return <TextWithCustomEmojis text={text} />;
  return pieces.map((piece, index) => (
    <Fragment key={index}>
      {piece.reference ? (
        <RoomReferenceChip kind={piece.reference.kind} seq={piece.reference.seq} text={piece.text} />
      ) : (
        <TextWithCustomEmojis text={piece.text} />
      )}
    </Fragment>
  ));
}

function TextWithMentions({ text }: { text: string }) {
  const read = useContext(MentionsOfMessage);
  const pieces = useMemo(() => textAroundMentions(text, read ? tagsRead(read) : []), [text, read]);
  return pieces.map(({ text: piece, mention }, index) => (
    <Fragment key={index}>
      {mention ? <span className={mentionClasses(mention, read?.you ?? null).join(" ")}>{piece}</span> : <TextWithReferences text={piece} />}
    </Fragment>
  ));
}

interface MarkdownNode {
  type: string;
  value?: string;
  children?: MarkdownNode[];
  data?: { hName?: string; hProperties?: Record<string, unknown> };
}

const KEPT_WHOLE = new Set(["link", "linkReference", "inlineCode", "code", "html"]);

/** Wraps each tag of a person or an agent in the text of an agent's answer in a span of its own, leaving links and code as they are. */
const remarkMentions =
  (read: MentionsRead) =>
  () =>
  (tree: MarkdownNode) => {
    const split = (node: MarkdownNode): MarkdownNode[] => {
      if (node.type === "text" && node.value)
        return textAroundMentions(node.value, tagsRead(read)).map(({ text, mention }) =>
          mention ? { type: "roomMention", data: { hName: "span", hProperties: { className: mentionClasses(mention, read.you) } }, children: [{ type: "text", value: text }] } : { type: "text", value: text },
        );
      if (node.children && !KEPT_WHOLE.has(node.type)) node.children = node.children.flatMap(split);
      return [node];
    };
    split(tree);
  };

/** Turns `#118` and `thread #118` references in an agent's markdown answer into clickable jump buttons, leaving links and code alone. */
const remarkRoomReferences =
  (roomRefs: RoomReferencesProvided) =>
  () =>
  (tree: MarkdownNode) => {
    const split = (node: MarkdownNode): MarkdownNode[] => {
      if (node.type === "text" && node.value) {
        const pieces = textAroundReferences(node.value, roomRefs.hasMessage, roomRefs.hasThread);
        if (pieces.length === 1 && !pieces[0]!.reference) return [node];
        return pieces.map((piece) =>
          piece.reference
            ? {
                type: "roomReference",
                data: {
                  hName: "button",
                  hProperties: {
                    "data-room-ref-kind": piece.reference.kind,
                    "data-room-ref-seq": String(piece.reference.seq),
                  },
                },
                children: [{ type: "text", value: piece.text }],
              }
            : { type: "text", value: piece.text },
        );
      }
      if (node.children && !KEPT_WHOLE.has(node.type)) node.children = node.children.flatMap(split);
      return [node];
    };
    split(tree);
  };

/** Turns `:custom_name:` tokens in an agent's markdown answer into inline custom emoji images, leaving links and code alone. */
const remarkCustomEmojis =
  (roomEmojis: RoomCustomEmojisProvided) =>
  () =>
  (tree: MarkdownNode) => {
    const split = (node: MarkdownNode): MarkdownNode[] => {
      if (node.type === "text" && node.value) {
        const pieces = splitCustomEmojiTokens(node.value, roomEmojis.byName);
        if (pieces.length === 1 && pieces[0]!.kind === "text") return [node];
        return pieces.map((piece) =>
          piece.kind === "emoji"
            ? {
                type: "customEmoji",
                data: {
                  hName: "img",
                  hProperties: {
                    className: ["inline-custom-emoji"],
                    src: roomEmojiAddress(roomEmojis.roomId, piece.emoji.id),
                    alt: `:${piece.emoji.name}:`,
                    title: `:${piece.emoji.name}:`,
                  },
                },
              }
            : { type: "text", value: piece.text },
        );
      }
      if (node.children && !KEPT_WHOLE.has(node.type)) node.children = node.children.flatMap(split);
      return [node];
    };
    split(tree);
  };

/** What a wrapped block keeps clear of its first line for the Copy/Copied button, without sizing every block to the longer error label. */
const widestCopyLabel = () => (t.chat.entry.copied.length > t.chat.entry.copy.length ? t.chat.entry.copied : t.chat.entry.copy);

function CodeBlock({ node: _node, ...props }: ComponentProps<"pre"> & ExtraProps) {
  const block = useRef<HTMLPreElement>(null);
  const [outcome, setOutcome] = useState<"copied" | "failed" | null>(null);
  useEffect(() => {
    if (!outcome) return;
    const backToCopy = setTimeout(() => setOutcome(null), COPY_OUTCOME_SHOWN_MS);
    return () => clearTimeout(backToCopy);
  }, [outcome]);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(codeIn(block.current));
      setOutcome("copied");
    } catch {
      setOutcome("failed");
    }
  };
  const label = outcome === "copied" ? t.chat.entry.copied : outcome === "failed" ? t.chat.entry.copyFailed : t.chat.entry.copy;
  return (
    <div className="copyable-code">
      <pre ref={block} {...props} data-copy-room={widestCopyLabel()}>
        <InsideCodeBlock.Provider value={true}>{props.children}</InsideCodeBlock.Provider>
      </pre>
      <button type="button" className={`code-copy ${outcome ? "shown" : ""}`} onClick={copy}>
        {label}
      </button>
    </div>
  );
}

/** Whether images from other sites show as links, where the page's own image policy isn't the one that applies, as in a plugin's canvas view. */
export const ExternalImagesBlocked = createContext<boolean | null>(null);

/** A badge is an image inside a link, and a link cannot hold another. */
const InsideLink = createContext(false);

function MarkdownLink({ node: _node, children, ...props }: ComponentProps<"a"> & ExtraProps) {
  const conversationId = useContext(FilesOfConversation);
  const filePath = typeof props.href === "string" ? fileLinkPath(props.href) : null;
  if (filePath !== null) {
    if (!conversationId) return <InsideLink.Provider value={true}>{children}</InsideLink.Provider>;
    return (
      <span className="file-link-edit">
        <button type="button" className="file-link" data-hint={hints.openFile} onClick={() => openFile(conversationId, filePath)}>
          <InsideLink.Provider value={true}>{children}</InsideLink.Provider>
        </button>
        <EditInEditorButton conversationId={conversationId} file={filePath} />
      </span>
    );
  }
  return (
    <a {...props} target="_blank" rel="noreferrer">
      <InsideLink.Provider value={true}>{children}</InsideLink.Provider>
    </a>
  );
}

/** The default drops `file://` links and takes a Windows path's drive, as in C:\shots\a.png, for an unsafe protocol. */
const keepingLocalPaths: UrlTransform = (url, key) => {
  if (key === "src" && isLocalImagePath(url)) return url;
  if (key === "href" && fileLinkPath(url) !== null) return url;
  return defaultUrlTransform(url);
};

function MarkdownImage({ node: _node, ...props }: ComponentProps<"img"> & ExtraProps) {
  const blockedByThisPage = useExternalImagesBlocked();
  const externalImagesBlocked = useContext(ExternalImagesBlocked) ?? blockedByThisPage;
  const insideLink = useContext(InsideLink);
  const conversationId = useContext(FilesOfConversation);
  const source = typeof props.src === "string" ? props.src : "";
  if (conversationId && isLocalImagePath(source)) return <img {...props} src={localImageUrl(conversationId, source)} />;
  if (!externalImagesBlocked || !isFromAnotherSite(source, location.origin)) return <img {...props} />;
  const site = siteOf(source, location.origin);
  const label = props.alt ? `${props.alt} (image from ${site})` : `Image from ${site}`;
  if (insideLink) return <span className="blocked-image">{label}</span>;
  return (
    <a href={source} target="_blank" rel="noreferrer" className="blocked-image" data-hint={hints.blockedImage}>
      {label}
    </a>
  );
}

const fenceNameOf = (className: string | undefined) => className?.match(/(?:^|\s)language-(\S+)/)?.[1] ?? null;

/** The code colored as `language`, plain where that is not a language the highlighter knows; for inside a `.highlighted-code` element. */
export function HighlightedText({ code, language }: { code: string; language: string }) {
  const spans = useMemo(() => highlightCode(code, language), [code, language]);
  if (!spans) return code;
  return spans.map(({ text, type }, index) =>
    type ? (
      <span key={index} className={`token ${type}`}>
        {text}
      </span>
    ) : (
      text
    ),
  );
}

function HighlightedCode({ code, fenceName, className }: { code: string; fenceName: string; className: string | undefined }) {
  return (
    <code className={`${className} highlighted-code`}>
      <HighlightedText code={code} language={fenceName} />
    </code>
  );
}

function MarkdownCode({ node: _node, children, ...props }: ComponentProps<"code"> & ExtraProps) {
  const conversationId = useContext(FilesOfConversation);
  const insideCodeBlock = useContext(InsideCodeBlock);
  const insideLink = useContext(InsideLink);
  const text = typeof children === "string" ? children : "";
  const fenceName = fenceNameOf(props.className);
  if (insideCodeBlock && fenceName && typeof children === "string") return <HighlightedCode code={text} fenceName={fenceName} className={props.className} />;
  if (!conversationId || insideCodeBlock || insideLink || !looksLikeFilePath(text)) return <code {...props}>{children}</code>;
  return (
    <span className="file-link-edit">
      <button type="button" className="file-link" data-hint={hints.openFile} onClick={() => openFile(conversationId, text)}>
        <code>{text}</code>
      </button>
      <EditInEditorButton conversationId={conversationId} file={text} />
    </span>
  );
}

function MarkdownButton({
  node: _node,
  children,
  ...props
}: ComponentProps<"button"> & ExtraProps & { "data-room-ref-kind"?: string; "data-room-ref-seq"?: string }) {
  const kind = props["data-room-ref-kind"];
  const seq = Number(props["data-room-ref-seq"]);
  if ((kind === "message" || kind === "thread") && Number.isSafeInteger(seq) && seq >= 1) {
    const text = typeof children === "string" ? children : Array.isArray(children) ? children.join("") : kind === "thread" ? `thread #${seq}` : `#${seq}`;
    return <RoomReferenceChip kind={kind} seq={seq} text={text} />;
  }
  return <button {...props}>{children}</button>;
}

const markdownComponents: Components = { a: MarkdownLink, img: MarkdownImage, pre: CodeBlock, code: MarkdownCode, button: MarkdownButton };

const STREAM_RENDER_INTERVAL_MS = 150;

/** Throttled, not debounced: a debounce would hold the text back for as long as the chunks keep arriving. */
function useThrottledText(text: string) {
  const [shown, setShown] = useState(text);
  const lastShownAt = useRef(0);
  useEffect(() => {
    if (text === shown) return;
    const timer = setTimeout(
      () => {
        lastShownAt.current = Date.now();
        setShown(text);
      },
      Math.max(0, lastShownAt.current + STREAM_RENDER_INTERVAL_MS - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [text, shown]);
  return shown;
}

/** Parsing is the costly part, so a re-render with the same text reuses the last result. */
const RenderedMarkdown = memo(function RenderedMarkdown({ text }: { text: string }) {
  const read = useContext(MentionsOfMessage);
  const roomEmojis = useContext(RoomCustomEmojisContext);
  const roomRefs = useContext(RoomReferencesContext);
  const remarkPlugins = useMemo(
    () => [
      remarkGfm,
      ...(read && taggedAnyone(read) ? [remarkMentions(read)] : []),
      ...(roomRefs ? [remarkRoomReferences(roomRefs)] : []),
      ...(roomEmojis && roomEmojis.byName.size > 0 ? [remarkCustomEmojis(roomEmojis)] : []),
    ],
    [read, roomRefs, roomEmojis],
  );
  return (
    <Markdown remarkPlugins={remarkPlugins} components={markdownComponents} urlTransform={keepingLocalPaths}>
      {text}
    </Markdown>
  );
});

export const MarkdownText = memo(function MarkdownText({ text, conversationId }: { text: string; conversationId?: string }) {
  const shown = useThrottledText(text);
  return (
    <FilesOfConversation.Provider value={conversationId ?? null}>
      <div className="markdown">
        <RenderedMarkdown text={shown} />
      </div>
    </FilesOfConversation.Provider>
  );
});

/** Innermost first, so the elements nest the way the markers do. */
const MARK_TAGS: [Mark, "s" | "em" | "strong"][] = [
  ["strike", "s"],
  ["italic", "em"],
  ["bold", "strong"],
];

function SlackInline({ inline }: { inline: LineInline }) {
  if (inline.kind === "link")
    return (
      <a href={inline.url} target="_blank" rel="noreferrer">
        {inline.text}
      </a>
    );
  if (inline.marks.includes("code")) return <MarkdownCode>{inline.text}</MarkdownCode>;
  return MARK_TAGS.reduce<ReactNode>((content, [mark, Tag]) => (inline.marks.includes(mark) ? <Tag>{content}</Tag> : content), <TextWithMentions text={inline.text} />);
}

/** One element per line, so a blank line keeps its height wherever it falls, even last in a block. */
function SlackLines({ inlines }: { inlines: Inline[] }) {
  return linesOfInlines(inlines).map((line, index) => (
    <div key={index} className="message-line">
      {line.length ? line.map((inline, at) => <SlackInline key={at} inline={inline} />) : <br />}
    </div>
  ));
}

function SlackBlock({ block }: { block: Block }) {
  switch (block.kind) {
    case "lines":
      return <SlackLines inlines={block.inlines} />;
    case "code":
      return (
        <CodeBlock>
          <MarkdownCode className={block.language ? `language-${block.language}` : undefined}>{block.code}</MarkdownCode>
        </CodeBlock>
      );
    case "quote":
      return (
        <blockquote>
          <SlackLines inlines={block.inlines} />
        </blockquote>
      );
    case "list": {
      const List = block.ordered ? "ol" : "ul";
      return (
        <List>
          {block.items.map((item, index) => (
            <li key={index}>
              <SlackLines inlines={item} />
            </li>
          ))}
        </List>
      );
    }
  }
}

/** A message the person wrote, in Slack's set of markdown, every line kept where it was typed. */
export const SlackMessageText = memo(function SlackMessageText({ text, conversationId }: { text: string; conversationId?: string }) {
  return (
    <FilesOfConversation.Provider value={conversationId ?? null}>
      <div className="markdown slack-message">
        {blocksOfMessage(text).map((block, index) => (
          <SlackBlock key={index} block={block} />
        ))}
      </div>
    </FilesOfConversation.Provider>
  );
});
