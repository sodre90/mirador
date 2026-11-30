import { useEffect, useRef, useState, type ChangeEvent, type KeyboardEvent } from "react";
import {
  GIF_PROVIDER_KEY_URLS,
  GIF_PROVIDERS,
  isWebLink,
  type GifProvider,
  type GifSearchSetting,
  type RecentRoomGif,
  type RoomGif,
  type RoomGifHit,
} from "../shared/room-gifs.ts";
import { t } from "./i18n/index.ts";
import {
  fetchRoomGifFromUrl,
  listRecentRoomGifs,
  pickSearchGif,
  reuseRoomGif,
  roomGifAddress,
  roomGifPreviewAddress,
  searchRoomGifs,
  uploadRoomGif,
} from "./room-gifs.ts";
import { saveSetting } from "./saved-setting.ts";

type PickerTab = "search" | "recent";

const SEARCH_DEBOUNCE_MS = 250;

export function RoomGifPicker({
  roomId,
  owns,
  gifSearch,
  initialQuery = "",
  onPick,
  onOpenSettings,
  onClose,
}: {
  roomId: string;
  owns: boolean;
  gifSearch: GifSearchSetting;
  initialQuery?: string;
  onPick: (gif: RoomGif) => void;
  onOpenSettings?: () => void;
  onClose: () => void;
}) {
  const words = t.rooms.gifs;
  const [tab, setTab] = useState<PickerTab>(gifSearch.ready || owns || initialQuery.trim() !== "" ? "search" : "recent");
  const [query, setQuery] = useState(initialQuery);
  const [hits, setHits] = useState<RoomGifHit[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [recent, setRecent] = useState<RecentRoomGif[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [picking, setPicking] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [setupProvider, setSetupProvider] = useState<GifProvider>(gifSearch.provider);
  const [setupKey, setSetupKey] = useState("");
  const [savingSetup, setSavingSetup] = useState(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    searchInput.current?.focus();
    searchInput.current?.select();
  }, []);

  const looksLikeLink = isWebLink(query);

  useEffect(() => {
    if (tab !== "search" || !gifSearch.ready || looksLikeLink) return;
    const controller = new AbortController();
    const immediate = query.trim() === "" || query === initialQuery;
    const run = async () => {
      setLoading(true);
      setProblem(null);
      try {
        const result = await searchRoomGifs(roomId, query, undefined, controller.signal);
        setHits(result.hits);
        setNextCursor(result.nextCursor);
      } catch (error) {
        if (controller.signal.aborted) return;
        setHits([]);
        setNextCursor(null);
        setProblem(error instanceof Error ? error.message : String(error));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    const timer = setTimeout(() => void run(), immediate ? 0 : SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [tab, gifSearch.ready, gifSearch.provider, gifSearch.filter, roomId, query, looksLikeLink]);

  useEffect(() => {
    if (tab !== "recent" || looksLikeLink) return;
    const controller = new AbortController();
    setLoading(true);
    setProblem(null);
    listRecentRoomGifs(roomId, query, controller.signal)
      .then((gifs) => {
        if (!controller.signal.aborted) setRecent(gifs);
      })
      .catch((error) => {
        if (!controller.signal.aborted) setProblem(error instanceof Error ? error.message : String(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [tab, roomId, query, looksLikeLink]);

  const loadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    setProblem(null);
    try {
      const result = await searchRoomGifs(roomId, query, nextCursor);
      setHits((current) => [...current, ...result.hits]);
      setNextCursor(result.nextCursor);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setLoadingMore(false);
    }
  };

  const pickHit = async (hit: RoomGifHit) => {
    if (picking !== null) return;
    setPicking(hit.token);
    setProblem(null);
    try {
      const gif = await pickSearchGif(roomId, hit.token);
      onPick(gif);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setPicking(null);
    }
  };

  const pickRecent = async (item: RecentRoomGif) => {
    const key = `${item.roomId}:${item.gif.id}`;
    if (picking !== null) return;
    setPicking(key);
    setProblem(null);
    try {
      const gif = await reuseRoomGif(roomId, item);
      onPick(gif);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setPicking(null);
    }
  };

  const sendFromLink = async () => {
    if (!looksLikeLink || picking !== null) return;
    setPicking("link");
    setProblem(null);
    try {
      const gif = await fetchRoomGifFromUrl(roomId, query.trim());
      onPick(gif);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setPicking(null);
    }
  };

  const onFilePicked = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || picking !== null) return;
    setPicking("upload");
    setProblem(null);
    try {
      const gif = await uploadRoomGif(roomId, file);
      onPick(gif);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setPicking(null);
    }
  };

  const saveSetup = async () => {
    const trimmed = setupKey.trim();
    if (!trimmed || savingSetup) return;
    setSavingSetup(true);
    setProblem(null);
    const saved = await saveSetting((requestId) => ({
      type: "settings.set-gif-search",
      requestId,
      settings: {
        provider: setupProvider,
        filter: gifSearch.filter,
        ...(setupProvider === "klipy" ? { klipyKey: trimmed } : { giphyKey: trimmed }),
      },
    }));
    setSavingSetup(false);
    if (saved) setProblem(saved);
    else setSetupKey("");
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
  };

  return (
    <div className="room-gif-picker" role="dialog" aria-label={words.pickerTitle} onKeyDown={onKeyDown}>
      <div className="room-gif-picker-head">
        <input
          ref={searchInput}
          type="search"
          className="room-gif-search-input"
          value={query}
          placeholder={words.searchPlaceholder}
          aria-label={words.searchPlaceholder}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && looksLikeLink) {
              event.preventDefault();
              void sendFromLink();
            }
          }}
        />
        <input ref={fileInput} type="file" accept="image/gif,image/webp,.gif,.webp" hidden onChange={(event) => void onFilePicked(event)} />
        <button type="button" className="room-gif-upload-button" disabled={picking !== null} onClick={() => fileInput.current?.click()}>
          {picking === "upload" ? words.uploading : words.upload}
        </button>
      </div>
      <div className="room-gif-tabs" role="tablist" aria-label={words.pickerTitle}>
        <button type="button" role="tab" aria-selected={tab === "search"} className={tab === "search" ? "active" : ""} onClick={() => setTab("search")}>
          {words.searchTab}
        </button>
        <button type="button" role="tab" aria-selected={tab === "recent"} className={tab === "recent" ? "active" : ""} onClick={() => setTab("recent")}>
          {words.recentTab}
        </button>
      </div>
      {problem && (
        <div className="notice-line room-gif-problem" role="alert">
          {problem}
        </div>
      )}
      <div className="room-gif-picker-body">
        {looksLikeLink ? (
          <div className="room-gif-link-card">
            <p>{words.linkDetected}</p>
            <button type="button" className="primary" disabled={picking !== null} onClick={() => void sendFromLink()}>
              {picking === "link" ? words.fetchingLink : words.sendFromLink}
            </button>
          </div>
        ) : tab === "search" ? (
          gifSearch.ready ? (
            <>
              {loading && hits.length === 0 ? (
                <div className="room-gif-empty">{words.searching}</div>
              ) : hits.length === 0 ? (
                <div className="room-gif-empty">{words.noResults}</div>
              ) : (
                <div className="room-gif-grid">
                  {hits.map((hit) => (
                    <button
                      key={hit.token}
                      type="button"
                      className={`room-gif-tile${picking === hit.token ? " picking" : ""}`}
                      disabled={picking !== null}
                      title={hit.title || words.gif}
                      aria-label={hit.title || words.gif}
                      onClick={() => void pickHit(hit)}
                    >
                      <img src={roomGifPreviewAddress(hit.previewUrl)} alt={hit.title || words.gif} width={hit.width} height={hit.height} loading="lazy" />
                    </button>
                  ))}
                </div>
              )}
              {nextCursor && (
                <div className="room-gif-more">
                  <button type="button" className="link" disabled={loadingMore} onClick={() => void loadMore()}>
                    {loadingMore ? words.loadingMore : words.loadMore}
                  </button>
                </div>
              )}
            </>
          ) : owns ? (
            <div className="room-gif-setup">
              <p>{words.setupHint}</p>
              <div className="room-gif-setup-providers">
                {GIF_PROVIDERS.map((provider) => (
                  <button
                    key={provider}
                    type="button"
                    className={setupProvider === provider ? "active" : ""}
                    onClick={() => setSetupProvider(provider)}
                  >
                    {words.providers[provider]}
                  </button>
                ))}
                <a href={GIF_PROVIDER_KEY_URLS[setupProvider]} target="_blank" rel="noreferrer" className="room-gif-key-link">
                  {words.getFreeKey(words.providers[setupProvider])}
                </a>
              </div>
              <div className="room-gif-setup-row">
                <input
                  type="password"
                  value={setupKey}
                  placeholder={words.apiKeyPlaceholder(words.providers[setupProvider])}
                  aria-label={words.apiKeyPlaceholder(words.providers[setupProvider])}
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setSetupKey(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void saveSetup();
                    }
                  }}
                />
                <button type="button" className="primary" disabled={!setupKey.trim() || savingSetup} onClick={() => void saveSetup()}>
                  {words.saveKey}
                </button>
              </div>
            </div>
          ) : (
            <div className="room-gif-empty">{words.searchNotSetUpForGuest}</div>
          )
        ) : loading && recent.length === 0 ? (
          <div className="room-gif-empty">{words.searching}</div>
        ) : recent.length === 0 ? (
          <div className="room-gif-empty">{words.noRecent}</div>
        ) : (
          <div className="room-gif-grid">
            {recent.map((item) => {
              const key = `${item.roomId}:${item.gif.id}`;
              return (
                <button
                  key={key}
                  type="button"
                  className={`room-gif-tile${picking === key ? " picking" : ""}`}
                  disabled={picking !== null}
                  title={item.gif.title || words.gif}
                  aria-label={item.gif.title || words.gif}
                  onClick={() => void pickRecent(item)}
                >
                  <img
                    src={roomGifAddress(item.roomId, item.gif.id)}
                    alt={item.gif.title || words.gif}
                    width={item.gif.width}
                    height={item.gif.height}
                    loading="lazy"
                  />
                </button>
              );
            })}
          </div>
        )}
      </div>
      {gifSearch.ready && tab === "search" && (
        <div className="room-gif-picker-foot">
          <span>
            {owns
              ? `${words.providers[gifSearch.provider]} · ${words.filters[gifSearch.filter]}`
              : words.savedOnHost}
          </span>
          {owns && onOpenSettings && (
            <button
              type="button"
              className="link"
              onClick={() => {
                onClose();
                onOpenSettings();
              }}
            >
              {words.configure}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
