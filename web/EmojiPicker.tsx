import { useEffect, useMemo, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import {
  applySkinTone,
  EMOJI_CATEGORIES,
  EMOJIS_BY_CATEGORY,
  QUICK_REACT_EMOJIS,
  searchEmojis,
  SKIN_TONES,
  type EmojiCategory,
  type SkinTone,
} from "../shared/emojis.ts";
import { cleanRoomEmojiName, customEmojiToken, isRoomEmojiName, type RoomCustomEmoji } from "../shared/room-emojis.ts";
import { t } from "./i18n/index.ts";
import {
  deleteRoomCustomEmoji,
  readEmojiSkinTone,
  readRecentEmojis,
  rememberRecentEmoji,
  roomEmojiAddress,
  saveEmojiSkinTone,
  uploadRoomCustomEmoji,
} from "./room-emojis.ts";

const CATEGORY_ICONS: Record<EmojiCategory, string> = {
  smileys: "😀",
  people: "👋",
  nature: "🌿",
  food: "🍕",
  travel: "🚀",
  activities: "🎉",
  objects: "💡",
  symbols: "✅",
  flags: "🏁",
};

type PickerSection = "recent" | "custom" | EmojiCategory;

const EMPTY_CUSTOM_EMOJIS: readonly RoomCustomEmoji[] = [];

export function EmojiPicker({
  roomId,
  customEmojis = EMPTY_CUSTOM_EMOJIS,
  canManageCustom = false,
  showQuickBar = false,
  onPick,
  onClose,
}: {
  roomId?: string;
  customEmojis?: readonly RoomCustomEmoji[];
  canManageCustom?: boolean;
  showQuickBar?: boolean;
  onPick: (emoji: string) => void;
  onClose: () => void;
}) {
  const words = t.emojis;
  const [query, setQuery] = useState("");
  const [recent, setRecent] = useState<string[]>(() => readRecentEmojis());
  const [skinTone, setSkinTone] = useState<SkinTone>(() => readEmojiSkinTone());
  const [activeSection, setActiveSection] = useState<PickerSection>(() =>
    customEmojis.length > 0 ? "custom" : readRecentEmojis().length > 0 ? "recent" : "smileys",
  );
  const [addingCustom, setAddingCustom] = useState(false);
  const [customName, setCustomName] = useState("");
  const [customFile, setCustomFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const searchInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    searchInput.current?.focus();
  }, []);

  const customByToken = useMemo(() => {
    const map = new Map<string, RoomCustomEmoji>();
    for (const item of customEmojis) map.set(customEmojiToken(item.name), item);
    return map;
  }, [customEmojis]);

  const visibleRecent = useMemo(
    () => recent.filter((item) => !item.startsWith(":") || customByToken.has(item)),
    [recent, customByToken],
  );

  const searchResults = useMemo(
    () => (query.trim() ? searchEmojis(query, { customEmojis, skinTone, limit: 64 }) : null),
    [query, customEmojis, skinTone],
  );

  const choose = (emoji: string) => {
    setRecent(rememberRecentEmoji(emoji));
    onPick(emoji);
  };

  const changeSkinTone = (tone: SkinTone) => {
    setSkinTone(tone);
    saveEmojiSkinTone(tone);
  };

  const onFileSelected = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    event.target.value = "";
    setCustomFile(file);
    setProblem(null);
    if (file && !customName.trim()) {
      setCustomName(cleanRoomEmojiName(file.name));
    }
  };

  const uploadCustom = async () => {
    if (!roomId || !customFile || uploading) return;
    const normalized = customName.trim().toLowerCase().replace(/^:+|:+$/g, "");
    if (!isRoomEmojiName(normalized)) {
      setProblem(t.problems.fixed["room-emoji-invalid-name"]);
      return;
    }
    setUploading(true);
    setProblem(null);
    try {
      await uploadRoomCustomEmoji(roomId, normalized, customFile);
      setCustomName("");
      setCustomFile(null);
      setAddingCustom(false);
      setActiveSection("custom");
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setUploading(false);
    }
  };

  const removeCustom = async (emoji: RoomCustomEmoji) => {
    if (!roomId) return;
    setProblem(null);
    try {
      await deleteRoomCustomEmoji(roomId, emoji.id);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (addingCustom) {
        setAddingCustom(false);
        setProblem(null);
      } else {
        onClose();
      }
    }
  };

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && searchResults && searchResults.length > 0) {
      event.preventDefault();
      const first = searchResults[0]!;
      choose(first.kind === "custom" ? first.token : first.glyph);
    }
  };

  const scrollToSection = (section: PickerSection) => {
    setActiveSection(section);
    setQuery("");
    const target = bodyRef.current?.querySelector<HTMLElement>(`[data-emoji-section="${section}"]`);
    target?.scrollIntoView({ block: "nearest" });
  };

  const hasCustomTab = roomId !== undefined && (customEmojis.length > 0 || canManageCustom);

  return (
    <div className="emoji-picker" role="dialog" aria-label={words.pickerTitle} onKeyDown={onKeyDown}>
      {showQuickBar && (
        <div className="emoji-quick-bar">
          {QUICK_REACT_EMOJIS.map((glyph) => (
            <button
              key={glyph}
              type="button"
              className="emoji-cell emoji-quick-cell"
              aria-label={glyph}
              onClick={() => choose(glyph)}
            >
              {glyph}
            </button>
          ))}
        </div>
      )}
      <div className="emoji-picker-head">
        <input
          ref={searchInput}
          type="search"
          className="emoji-search-input"
          value={query}
          placeholder={words.searchPlaceholder}
          aria-label={words.searchPlaceholder}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onSearchKeyDown}
        />
        {roomId && canManageCustom && (
          <button
            type="button"
            className={`emoji-add-custom-toggle${addingCustom ? " active" : ""}`}
            onClick={() => {
              setAddingCustom((open) => !open);
              setProblem(null);
            }}
          >
            + {words.custom}
          </button>
        )}
      </div>

      {addingCustom && roomId && canManageCustom && (
        <div className="emoji-custom-form">
          <div className="emoji-custom-form-row">
            <input
              type="text"
              className="emoji-custom-name-input"
              value={customName}
              placeholder={words.customNamePlaceholder}
              aria-label={words.customNameLabel}
              onChange={(event) => setCustomName(event.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ""))}
            />
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp,.png,.jpg,.jpeg,.gif,.webp"
              hidden
              onChange={onFileSelected}
            />
            <button type="button" className="emoji-custom-file-button" onClick={() => fileInput.current?.click()}>
              {customFile ? customFile.name : words.chooseImage}
            </button>
          </div>
          <div className="emoji-custom-form-actions">
            <button
              type="button"
              className="primary"
              disabled={!customFile || !isRoomEmojiName(customName) || uploading}
              onClick={() => void uploadCustom()}
            >
              {uploading ? words.uploading : words.upload}
            </button>
            <button
              type="button"
              onClick={() => {
                setAddingCustom(false);
                setProblem(null);
              }}
            >
              {words.cancel}
            </button>
          </div>
        </div>
      )}

      {problem && (
        <div className="notice-line emoji-picker-problem" role="alert">
          {problem}
        </div>
      )}

      {!searchResults && (
        <div className="emoji-category-tabs" role="tablist" aria-label={words.pickerTitle}>
          {visibleRecent.length > 0 && (
            <button
              type="button"
              role="tab"
              aria-selected={activeSection === "recent"}
              aria-label={words.recent}
              title={words.recent}
              className={activeSection === "recent" ? "active" : ""}
              onClick={() => scrollToSection("recent")}
            >
              🕒
            </button>
          )}
          {hasCustomTab && (
            <button
              type="button"
              role="tab"
              aria-selected={activeSection === "custom"}
              aria-label={words.custom}
              title={words.custom}
              className={activeSection === "custom" ? "active" : ""}
              onClick={() => scrollToSection("custom")}
            >
              ⭐
            </button>
          )}
          {EMOJI_CATEGORIES.map((category) => (
            <button
              key={category}
              type="button"
              role="tab"
              aria-selected={activeSection === category}
              aria-label={words.categories[category]}
              title={words.categories[category]}
              className={activeSection === category ? "active" : ""}
              onClick={() => scrollToSection(category)}
            >
              {CATEGORY_ICONS[category]}
            </button>
          ))}
        </div>
      )}

      <div ref={bodyRef} className="emoji-picker-body">
        {searchResults ? (
          searchResults.length === 0 ? (
            <div className="emoji-picker-empty">{words.noMatches}</div>
          ) : (
            <div className="emoji-grid">
              {searchResults.map((match) =>
                match.kind === "custom" && roomId ? (
                  <button
                    key={`custom:${match.emoji.id}`}
                    type="button"
                    className="emoji-cell emoji-cell-custom"
                    title={match.token}
                    aria-label={match.token}
                    onClick={() => choose(match.token)}
                  >
                    <img src={roomEmojiAddress(roomId, match.emoji.id)} alt={match.token} />
                  </button>
                ) : match.kind === "standard" ? (
                  <button
                    key={match.item.name}
                    type="button"
                    className="emoji-cell"
                    title={`:${match.item.name}:`}
                    aria-label={`:${match.item.name}:`}
                    onClick={() => choose(match.glyph)}
                  >
                    {match.glyph}
                  </button>
                ) : null,
              )}
            </div>
          )
        ) : (
          <>
            {visibleRecent.length > 0 && (
              <section className="emoji-section" data-emoji-section="recent">
                <h4 className="emoji-section-title">{words.recent}</h4>
                <div className="emoji-grid">
                  {visibleRecent.map((item) => {
                    const custom = customByToken.get(item);
                    if (custom && roomId) {
                      return (
                        <button
                          key={`recent:${item}`}
                          type="button"
                          className="emoji-cell emoji-cell-custom"
                          title={item}
                          aria-label={item}
                          onClick={() => choose(item)}
                        >
                          <img src={roomEmojiAddress(roomId, custom.id)} alt={item} />
                        </button>
                      );
                    }
                    return (
                      <button
                        key={`recent:${item}`}
                        type="button"
                        className="emoji-cell"
                        title={item}
                        aria-label={item}
                        onClick={() => choose(item)}
                      >
                        {item}
                      </button>
                    );
                  })}
                </div>
              </section>
            )}

            {hasCustomTab && roomId && (
              <section className="emoji-section" data-emoji-section="custom">
                <h4 className="emoji-section-title">{words.custom}</h4>
                {customEmojis.length === 0 ? (
                  <p className="emoji-section-empty">{words.noCustomYet}</p>
                ) : (
                  <div className="emoji-grid">
                    {customEmojis.map((emoji) => {
                      const token = customEmojiToken(emoji.name);
                      return (
                        <div key={emoji.id} className="emoji-custom-wrap">
                          <button
                            type="button"
                            className="emoji-cell emoji-cell-custom"
                            title={token}
                            aria-label={token}
                            onClick={() => choose(token)}
                          >
                            <img src={roomEmojiAddress(roomId, emoji.id)} alt={token} />
                          </button>
                          {canManageCustom && (
                            <button
                              type="button"
                              className="emoji-custom-remove"
                              aria-label={words.deleteCustom(emoji.name)}
                              title={words.deleteCustom(emoji.name)}
                              onClick={(event) => {
                                event.stopPropagation();
                                void removeCustom(emoji);
                              }}
                            >
                              ×
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

            {EMOJI_CATEGORIES.map((category) => (
              <section key={category} className="emoji-section" data-emoji-section={category}>
                <h4 className="emoji-section-title">{words.categories[category]}</h4>
                <div className="emoji-grid">
                  {EMOJIS_BY_CATEGORY[category].map((item) => {
                    const glyph = applySkinTone(item.emoji, skinTone, item.skinTone);
                    return (
                      <button
                        key={item.name}
                        type="button"
                        className="emoji-cell"
                        title={`:${item.name}:`}
                        aria-label={`:${item.name}:`}
                        onClick={() => choose(glyph)}
                      >
                        {glyph}
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          </>
        )}
      </div>

      <div className="emoji-picker-foot">
        <span className="emoji-skin-tone-label">{words.skinToneLabel}</span>
        <div className="emoji-skin-tones" role="radiogroup" aria-label={words.skinToneLabel}>
          {SKIN_TONES.map((tone, index) => (
            <button
              key={tone || "default"}
              type="button"
              role="radio"
              aria-checked={skinTone === tone}
              aria-label={words.skinTones[index]}
              title={words.skinTones[index]}
              className={`emoji-skin-tone-button${skinTone === tone ? " active" : ""}`}
              onClick={() => changeSkinTone(tone)}
            >
              {applySkinTone("👍", tone, true)}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
