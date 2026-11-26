import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { api, ApiError, postJson, uploadPageImage, type Chapter, type ChapterSummary, type Genre, type Role, type Series, type User } from "./api";

const genres: Genre[] = ["Fantasy", "Romance", "Mystery", "Slice of life", "Adventure", "Sci-fi"];
const coverStyles = ["lantern", "afternoon", "case", "sunday", "starling", "almost"];

type Route =
  | { screen: "discover" | "library" | "studio" }
  | { screen: "series"; id: string }
  | { screen: "reader"; id: string };

function routeFromHash(): Route {
  const [screen, id] = window.location.hash.replace(/^#\/?/, "").split("/");
  if (screen === "series" && id) return { screen, id };
  if (screen === "reader" && id) return { screen, id };
  if (screen === "library" || screen === "studio") return { screen };
  return { screen: "discover" };
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

async function loadSeriesList(url: string) {
  return (await api<{ series: Series[] }>(url)).series;
}

function App() {
  const [route, setRoute] = useState<Route>(routeFromHash);
  const [user, setUser] = useState<User | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [authError, setAuthError] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [genre, setGenre] = useState("All stories");
  const [catalog, setCatalog] = useState<Series[]>([]);
  const [recommendations, setRecommendations] = useState<Series[]>([]);
  const [library, setLibrary] = useState<Series[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState(true);
  const [appError, setAppError] = useState("");

  const navigate = useCallback((destination: string) => {
    window.location.hash = destination;
    setRoute(routeFromHash());
    window.scrollTo({ top: 0, behavior: "smooth" });
  }, []);

  useEffect(() => {
    const handleHashChange = () => setRoute(routeFromHash());
    window.addEventListener("hashchange", handleHashChange);
    return () => window.removeEventListener("hashchange", handleHashChange);
  }, []);

  useEffect(() => {
    api<{ user: User | null }>("/api/auth/me")
      .then(({ user: account }) => setUser(account))
      .catch((error: unknown) => setAppError(errorText(error)));
  }, []);

  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      const params = new URLSearchParams();
      if (search.trim()) params.set("q", search.trim());
      if (genre !== "All stories") params.set("genre", genre);
      setLoadingCatalog(true);
      api<{ series: Series[] }>(`/api/series${params.size ? `?${params}` : ""}`)
        .then(({ series }) => {
          if (active) {
            setCatalog(series);
            setAppError("");
          }
        })
        .catch((error: unknown) => {
          if (active) setAppError(errorText(error));
        })
        .finally(() => {
          if (active) setLoadingCatalog(false);
        });
    }, search ? 180 : 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [search, genre]);

  const refreshAccountData = useCallback(async (account: User | null) => {
    if (!account) {
      setLibrary([]);
      try {
        const suggested = await api<{ recommendations: Series[] }>("/api/recommendations");
        setRecommendations(suggested.recommendations);
      } catch (error) {
        setAppError(errorText(error));
      }
      return;
    }
    try {
      const [saved, suggested] = await Promise.all([
        loadSeriesList("/api/library"),
        api<{ recommendations: Series[] }>("/api/recommendations"),
      ]);
      setLibrary(saved);
      setRecommendations(suggested.recommendations);
    } catch (error) {
      setAppError(errorText(error));
    }
  }, []);

  useEffect(() => {
    void refreshAccountData(user);
  }, [user, refreshAccountData]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 3200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const savedIds = useMemo(() => new Set(library.map((item) => item.id)), [library]);

  async function toggleSaved(series: Series) {
    if (!user) {
      setAuthError("Sign in to save stories to your library.");
      setAuthOpen(true);
      return;
    }
    try {
      if (savedIds.has(series.id)) {
        await api(`/api/library/${series.id}`, { method: "DELETE" });
        setLibrary((items) => items.filter((item) => item.id !== series.id));
        void refreshAccountData(user);
        setNotice("Removed from your library");
      } else {
        await api(`/api/library/${series.id}`, { method: "POST" });
        setLibrary((items) => [series, ...items]);
        void refreshAccountData(user);
        setNotice("Saved to your library");
      }
    } catch (error) {
      setAppError(errorText(error));
    }
  }

  async function signOut() {
    try {
      await api("/api/auth/logout", { method: "POST" });
      setUser(null);
      setNotice("You are signed out");
    } catch (error) {
      setAppError(errorText(error));
    }
  }

  function onAuthenticated(account: User) {
    setUser(account);
    setAuthOpen(false);
    setAuthError("");
    setNotice(`Welcome, ${account.displayName}`);
  }

  const isLibrary = route.screen === "library";
  const isStudio = route.screen === "studio";

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#discover" onClick={() => navigate("discover")} aria-label="Panel home">
          <span className="brand-mark">P</span><span>panel<span className="brand-dot">.</span></span>
        </a>
        <nav className="primary-nav" aria-label="Main navigation">
          <a className={route.screen === "discover" ? "nav-item active" : "nav-item"} href="#discover" onClick={() => navigate("discover")}>Discover</a>
          <a className={isLibrary ? "nav-item active" : "nav-item"} href="#library" onClick={(event) => {
            if (!user) { event.preventDefault(); setAuthOpen(true); return; }
            navigate("library");
          }}>My library</a>
          {user?.role === "creator" && <a className={isStudio ? "nav-item active" : "nav-item"} href="#studio" onClick={() => navigate("studio")}>Creator studio</a>}
        </nav>
        <div className="account-actions">
          {user ? (
            <>
              <span className="user-greeting"><span className="avatar">{user.displayName.slice(0, 1).toUpperCase()}</span><span>{user.displayName}</span></span>
              <button className="text-button" type="button" onClick={() => void signOut()}>Sign out</button>
            </>
          ) : (
            <button className="button button-dark button-small" type="button" onClick={() => { setAuthError(""); setAuthOpen(true); }}>Sign in <span aria-hidden="true">↗</span></button>
          )}
        </div>
      </header>

      <main>
        {appError && <div className="global-alert" role="alert">{appError}<button type="button" aria-label="Dismiss error" onClick={() => setAppError("")}>×</button></div>}
        {route.screen === "discover" && (
          <DiscoverPage
            catalog={catalog}
            recommendations={recommendations}
            loading={loadingCatalog}
            search={search}
            genre={genre}
            user={user}
            savedIds={savedIds}
            onSearch={setSearch}
            onGenre={setGenre}
            onNavigate={navigate}
            onSave={(series) => void toggleSaved(series)}
          />
        )}
        {route.screen === "library" && (
          <LibraryPage series={library} recommendations={recommendations} onNavigate={navigate} onSave={(series) => void toggleSaved(series)} savedIds={savedIds} />
        )}
        {route.screen === "studio" && user?.role === "creator" && (
          <CreatorStudio onNotice={setNotice} onNavigate={navigate} />
        )}
        {route.screen === "studio" && user?.role !== "creator" && (
          <CreatorPrompt onCreateAccount={() => { setAuthError(""); setAuthOpen(true); }} />
        )}
        {route.screen === "series" && (
          <SeriesPage
            id={route.id}
            saved={savedIds.has(route.id)}
            user={user}
            onNavigate={navigate}
            onSave={toggleSaved}
            onAskAuth={() => setAuthOpen(true)}
          />
        )}
        {route.screen === "reader" && (
          <ReaderPage id={route.id} user={user} onBack={navigate} onNotice={setNotice} />
        )}
      </main>

      <Footer />
      {notice && <div className="toast" role="status">{notice}</div>}
      {authOpen && <AuthDialog initialError={authError} onClose={() => setAuthOpen(false)} onAuthenticated={onAuthenticated} />}
    </div>
  );
}

interface DiscoverPageProps {
  catalog: Series[];
  recommendations: Series[];
  loading: boolean;
  search: string;
  genre: string;
  user: User | null;
  savedIds: Set<string>;
  onSearch: (value: string) => void;
  onGenre: (value: string) => void;
  onNavigate: (destination: string) => void;
  onSave: (series: Series) => void;
}

function DiscoverPage(props: DiscoverPageProps) {
  const { catalog, recommendations, loading, search, genre, user, savedIds, onSearch, onGenre, onNavigate, onSave } = props;
  return (
    <>
      <section className="hero">
        <div className="hero-copy">
          <p className="eyebrow"><span className="eyebrow-pip" /> Independent stories, thoughtfully collected</p>
          <h1>Find a world<br />worth <em>getting lost in.</em></h1>
          <p className="hero-text">Read independent manga, meet the creators behind it, and keep every new favorite close.</p>
          <a className="button button-dark" href="#catalog" onClick={(event) => { event.preventDefault(); document.querySelector("#catalog")?.scrollIntoView({ behavior: "smooth" }); }}>Explore the library <span aria-hidden="true">↓</span></a>
          <div className="hero-meta"><span className="tiny-spark">✳</span> A growing library of creator-owned stories</div>
        </div>
        <div className="hero-illustration" aria-label="Original Panel story covers">
          <div className="hero-orbit" />
          <div className="hero-cover hero-cover-left"><small>VOL. 01</small><span>THE LAST<br />LANTERN</span><i className="hero-cover-moon" /></div>
          <div className="hero-cover hero-cover-right"><small>A NEW STORY</small><span>A BLUE<br />AFTERNOON</span><i className="hero-cover-person" /></div>
          <div className="hero-note">TURN THE<br />PAGE <b>↗</b></div>
          <span className="hero-deco deco-a">✦</span><span className="hero-deco deco-b">✳</span>
          <div className="hero-caption">STORIES WITH A SOUL <span>—</span> 01 / 06</div>
        </div>
      </section>

      {user && recommendations.length > 0 && (
        <section className="recommend-section">
          <div className="section-title-row">
            <div><p className="eyebrow">A LITTLE SOMETHING FOR YOU</p><h2>Picked for your next chapter<span>.</span></h2></div>
          </div>
          <div className="recommend-strip">
            {recommendations.slice(0, 3).map((series) => <Recommendation key={series.id} series={series} onNavigate={onNavigate} />)}
          </div>
        </section>
      )}

      <section className="catalog-section" id="catalog">
        <div className="section-title-row">
          <div><p className="eyebrow">THE LIBRARY</p><h2>One more chapter<span>.</span></h2></div>
          <label className="search-field">
            <span aria-hidden="true">⌕</span>
            <span className="sr-only">Search manga</span>
            <input value={search} onChange={(event) => onSearch(event.target.value)} placeholder="Search stories..." />
            <kbd>/</kbd>
          </label>
        </div>
        <div className="catalog-toolbar">
          <div className="genre-list" aria-label="Filter stories by genre">
            {["All stories", ...genres].map((item) => (
              <button key={item} type="button" className={`genre-pill ${genre === item ? "selected" : ""}`} aria-pressed={genre === item} onClick={() => onGenre(item)}>{item}</button>
            ))}
          </div>
          <span className="catalog-count">{loading ? "Finding stories…" : `${catalog.length} ${catalog.length === 1 ? "story" : "stories"}`}</span>
        </div>
        {loading ? (
          <div className="series-grid" aria-label="Loading stories">{Array.from({ length: 6 }, (_, index) => <div className="series-skeleton" key={index} />)}</div>
        ) : catalog.length > 0 ? (
          <SeriesGrid series={catalog} savedIds={savedIds} onNavigate={onNavigate} onSave={onSave} />
        ) : (
          <div className="empty-panel"><span className="empty-icon">⌕</span><h3>No stories found</h3><p>Try a different title or genre, and see what turns up.</p><button className="text-button" type="button" onClick={() => { onSearch(""); onGenre("All stories"); }}>Clear filters</button></div>
        )}
      </section>
    </>
  );
}

function Recommendation({ series, onNavigate }: { series: Series; onNavigate: (destination: string) => void }) {
  return (
    <button className="recommend-card" type="button" onClick={() => onNavigate(`series/${series.id}`)}>
      <Cover series={series} compact />
      <span className="recommend-copy"><span className="eyebrow">BECAUSE YOU READ</span><strong>{series.title}</strong><small>{series.genre} · {series.chapterCount} chapters</small></span>
      <span className="recommend-arrow" aria-hidden="true">↗</span>
    </button>
  );
}

function SeriesGrid({ series, savedIds, onNavigate, onSave }: {
  series: Series[];
  savedIds: Set<string>;
  onNavigate: (destination: string) => void;
  onSave: (series: Series) => void;
}) {
  return (
    <div className="series-grid">
      {series.map((item) => (
        <article className="series-card" key={item.id}>
          <button type="button" className="cover-button" onClick={() => onNavigate(`series/${item.id}`)} aria-label={`View ${item.title}`}>
            <Cover series={item} />
          </button>
          <button className={`save-button ${savedIds.has(item.id) ? "is-saved" : ""}`} type="button" onClick={() => onSave(item)} aria-label={savedIds.has(item.id) ? `Remove ${item.title} from library` : `Save ${item.title} to library`}>
            {savedIds.has(item.id) ? "♥" : "♡"}
          </button>
          <button type="button" className="series-info" onClick={() => onNavigate(`series/${item.id}`)}>
            <span className="series-title">{item.title}</span>
            <span className="series-meta">{item.genre} <i>·</i> {item.chapterCount} {item.chapterCount === 1 ? "chapter" : "chapters"}</span>
            <span className="series-creator">by {item.creatorName}</span>
          </button>
        </article>
      ))}
    </div>
  );
}

function Cover({ series, compact = false }: { series: Series; compact?: boolean }) {
  return (
    <span className={`cover-art cover-${series.cover} ${compact ? "cover-compact" : ""}`} aria-hidden="true">
      <span className="cover-japanese">{series.genre === "Fantasy" ? "月夜の旅" : series.genre === "Romance" ? "青い午後" : "物語"}</span>
      <strong>{series.title}</strong>
      <small>AN ORIGINAL STORY</small>
      <i className="cover-figure" />
      <i className="cover-orb" />
    </span>
  );
}

function LibraryPage({ series, recommendations, onNavigate, onSave, savedIds }: {
  series: Series[];
  recommendations: Series[];
  onNavigate: (destination: string) => void;
  onSave: (series: Series) => void;
  savedIds: Set<string>;
}) {
  return (
    <section className="inner-page">
      <p className="eyebrow">YOUR LITTLE CORNER OF THE LIBRARY</p>
      <div className="section-title-row"><div><h1 className="page-title">My library<span>.</span></h1><p className="page-lede">The stories you want to keep close.</p></div><span className="soft-count">{series.length} saved</span></div>
      {series.length ? <SeriesGrid series={series} savedIds={savedIds} onNavigate={onNavigate} onSave={onSave} /> : (
        <div className="empty-panel library-empty"><span className="empty-icon">♡</span><h3>Your next favorite is out there</h3><p>Save stories as you discover them and they’ll find a home here.</p><button className="button button-dark" type="button" onClick={() => onNavigate("discover")}>Browse the library <span>↗</span></button></div>
      )}
      {recommendations.length > 0 && <div className="library-recs"><p className="eyebrow">A FEW MORE TO EXPLORE</p><div className="recommend-strip">{recommendations.slice(0, 3).map((item) => <Recommendation key={item.id} series={item} onNavigate={onNavigate} />)}</div></div>}
    </section>
  );
}

function SeriesPage({ id, saved, user, onNavigate, onSave, onAskAuth }: {
  id: string;
  saved: boolean;
  user: User | null;
  onNavigate: (destination: string) => void;
  onSave: (series: Series) => Promise<void>;
  onAskAuth: () => void;
}) {
  const [series, setSeries] = useState<Series | null>(null);
  const [chapters, setChapters] = useState<ChapterSummary[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    setSeries(null);
    setError("");
    api<{ series: Series; chapters: ChapterSummary[] }>(`/api/series/${id}`)
      .then((result) => {
        if (active) { setSeries(result.series); setChapters(result.chapters); }
      })
      .catch((reason: unknown) => { if (active) setError(errorText(reason)); });
    return () => { active = false; };
  }, [id]);

  if (error) return <ErrorPage message={error} onBack={() => onNavigate("discover")} />;
  if (!series) return <LoadingPage />;

  async function handleSave() {
    if (!user) { onAskAuth(); return; }
    if (!series) return;
    setBusy(true);
    try { await onSave(series); } finally { setBusy(false); }
  }

  return (
    <section className="series-page inner-page">
      <button className="back-link" type="button" onClick={() => onNavigate("discover")}>← Back to the library</button>
      <div className="series-hero">
        <div className="series-detail-cover"><Cover series={series} /></div>
        <div className="series-description">
          <span className="tag">{series.genre}</span><p className="eyebrow">A STORY BY {series.creatorName.toUpperCase()}</p>
          <h1>{series.title}<span>.</span></h1>
          <p className="series-synopsis">{series.description}</p>
          <p className="series-chapter-count">{chapters.length} published {chapters.length === 1 ? "chapter" : "chapters"}</p>
          <div className="series-actions">
            {chapters[0] && <button className="button button-dark" type="button" onClick={() => onNavigate(`reader/${chapters[0].id}`)}>{chapters.length > 1 ? "Start reading" : "Read chapter"} <span>↗</span></button>}
            <button className="button button-outline" disabled={busy} type="button" onClick={() => void handleSave()}>{saved ? "♥ In your library" : "♡ Save to library"}</button>
          </div>
        </div>
      </div>
      <div className="chapter-list">
        <div className="list-heading"><div><p className="eyebrow">THE STORY SO FAR</p><h2>Chapters</h2></div><span>{chapters.length} available</span></div>
        {chapters.length ? chapters.map((chapter) => (
          <button className="chapter-row" key={chapter.id} type="button" onClick={() => onNavigate(`reader/${chapter.id}`)}>
            <span className="chapter-number">{String(chapter.chapterNumber).padStart(2, "0")}</span><span className="chapter-title">{chapter.title}<small>Chapter {chapter.chapterNumber}</small></span><span className="chapter-date">{new Date(chapter.publishedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}</span><span className="chapter-arrow">↗</span>
          </button>
        )) : <p className="inline-empty">No chapters published just yet.</p>}
      </div>
    </section>
  );
}

function ReaderPage({ id, user, onBack, onNotice }: { id: string; user: User | null; onBack: (destination: string) => void; onNotice: (text: string) => void }) {
  const [chapter, setChapter] = useState<Chapter | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    setChapter(null);
    setReady(false);
    api<{ chapter: Chapter }>(`/api/chapters/${id}`)
      .then(async ({ chapter: result }) => {
        if (!active) return;
        setChapter(result);
        let resumeAt = 0;
        if (user) {
          try {
            const progress = await api<{ pageNumber: number }>(`/api/progress/${id}`);
            resumeAt = progress.pageNumber;
          } catch (reason) {
            if (reason instanceof ApiError && reason.status === 401) {
              onNotice("Your session expired. Sign in again to sync reading progress.");
            } else {
              throw reason;
            }
          }
        }
        if (active) { setPageIndex(resumeAt); setReady(true); }
      })
      .catch((reason: unknown) => { if (active) setError(errorText(reason)); });
    return () => { active = false; };
  }, [id, user]);

  useEffect(() => {
    if (!ready || !user || !chapter) return;
    const timer = window.setTimeout(() => {
      api(`/api/progress/${chapter.id}`, { method: "PUT", body: JSON.stringify({ pageNumber: pageIndex }) })
        .then(() => onNotice("Reading progress saved"))
        .catch((reason: unknown) => onNotice(`Couldn't save progress: ${errorText(reason)}`));
    }, 500);
    return () => window.clearTimeout(timer);
  }, [ready, user, chapter, pageIndex, onNotice]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "ArrowRight") setPageIndex((index) => Math.min(index + 1, (chapter?.pages.length ?? 1) - 1));
      if (event.key === "ArrowLeft") setPageIndex((index) => Math.max(index - 1, 0));
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [chapter]);

  if (error) return <ErrorPage message={error} onBack={() => onBack("discover")} />;
  if (!chapter) return <LoadingPage />;
  const page = chapter.pages[pageIndex];
  const progress = Math.round(((pageIndex + 1) / chapter.pages.length) * 100);

  return (
    <section className="reader-page">
      <div className="reader-topline">
        <button className="back-link" type="button" onClick={() => onBack(`series/${chapter.seriesId}`)}>← {chapter.seriesTitle}</button>
        <span>CHAPTER {chapter.chapterNumber} <i>·</i> {chapter.title}</span>
        <button className="reader-save" type="button" onClick={() => onNotice(user ? "Your progress is saved as you read" : "Sign in to keep your reading progress")}>{user ? "Progress saved ✓" : "Save progress ↗"}</button>
      </div>
      <div className="reader-progress"><span style={{ width: `${progress}%` }} /></div>
      <div className="reader-body">
        <p className="eyebrow">PAGE {String(pageIndex + 1).padStart(2, "0")} OF {String(chapter.pages.length).padStart(2, "0")}</p>
        <h1>{chapter.seriesTitle}</h1>
        <div className={`reader-art scene-${page.scene}`}>
          {page.imageUrl ? <img src={page.imageUrl} alt={`Illustration for ${chapter.title}, page ${pageIndex + 1}`} /> : (
            <div className="reader-art-placeholder"><span className="reader-sun" /><span className="reader-silhouette" /><span className="reader-horizon" /><span className="reader-art-label">A STORYBOARD PREVIEW</span></div>
          )}
          <p className="reader-caption">{page.text}</p>
        </div>
        <div className="reader-controls">
          <button className="button button-outline" type="button" disabled={pageIndex === 0} onClick={() => setPageIndex((value) => Math.max(0, value - 1))}>← Previous</button>
          <span>{pageIndex + 1} / {chapter.pages.length}</span>
          <button className="button button-dark" type="button" disabled={pageIndex === chapter.pages.length - 1} onClick={() => setPageIndex((value) => Math.min(chapter.pages.length - 1, value + 1))}>Next page →</button>
        </div>
        <p className="reader-hint">Use ← and → on your keyboard to turn pages</p>
      </div>
    </section>
  );
}

function CreatorStudio({ onNotice, onNavigate }: { onNotice: (text: string) => void; onNavigate: (destination: string) => void }) {
  const [series, setSeries] = useState<Series[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [creatingSeries, setCreatingSeries] = useState(false);
  const [creatingChapter, setCreatingChapter] = useState(false);

  const refresh = useCallback(() => {
    setLoading(true);
    api<{ series: Series[] }>("/api/creator/series")
      .then((result) => {
        setSeries(result.series);
        setSelectedId((id) => result.series.some((item) => item.id === id) ? id : result.series[0]?.id ?? "");
      })
      .catch((reason: unknown) => setError(errorText(reason)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => refresh(), [refresh]);

  async function createSeries(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    setCreatingSeries(true);
    setError("");
    const form = new FormData(formElement);
    try {
      const result = await postJson<{ series: Series }>("/api/creator/series", {
        title: form.get("title"),
        genre: form.get("genre"),
        cover: form.get("cover"),
        description: form.get("description"),
      });
      setSeries((items) => [result.series, ...items]);
      setSelectedId(result.series.id);
      formElement.reset();
      onNotice("Your series is live");
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setCreatingSeries(false);
    }
  }

  async function createChapter(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedId) return;
    const formElement = event.currentTarget;
    setCreatingChapter(true);
    setError("");
    const form = new FormData(formElement);
    const fileList = form.getAll("pages").filter((item): item is File => item instanceof File && item.size > 0);
    const pageCopy = String(form.get("pageCopy") ?? "").split(/\n\s*\n/).map((text) => text.trim()).filter(Boolean);
    const pageCount = Math.max(fileList.length, pageCopy.length);
    if (pageCount < 1 || pageCount > 40) {
      setError("Add at least one page and no more than 40 pages. Separate page text with a blank line.");
      setCreatingChapter(false);
      return;
    }
    try {
      const pages = [];
      for (let index = 0; index < pageCount; index += 1) {
        const text = pageCopy[index] ?? "";
        const imageUrl = fileList[index] ? await uploadPageImage(fileList[index]) : undefined;
        pages.push({ text, ...(imageUrl ? { imageUrl } : {}) });
      }
      const result = await postJson<{ chapter: { id: string } }>(`/api/creator/series/${selectedId}/chapters`, {
        title: form.get("chapterTitle"),
        chapterNumber: Number(form.get("chapterNumber")),
        pages,
      });
      formElement.reset();
      refresh();
      onNotice("Chapter published");
      onNavigate(`reader/${result.chapter.id}`);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setCreatingChapter(false);
    }
  }

  return (
    <section className="inner-page studio-page">
      <p className="eyebrow">MAKE SOMETHING THAT LASTS</p>
      <div className="section-title-row"><div><h1 className="page-title">Creator studio<span>.</span></h1><p className="page-lede">Your stories belong here. Start a series, then publish its first chapter.</p></div><span className="creator-badge">CREATOR ACCOUNT</span></div>
      {error && <div className="form-alert" role="alert">{error}</div>}
      <div className="studio-columns">
        <form className="studio-form" onSubmit={(event) => void createSeries(event)}>
          <div className="form-heading"><span className="step-number">01</span><div><h2>Start a new series</h2><p>Give readers a reason to turn the page.</p></div></div>
          <label>Series title<input name="title" required minLength={2} maxLength={100} placeholder="The name of your story" /></label>
          <label>Genre<select name="genre" defaultValue="Fantasy">{genres.map((item) => <option key={item}>{item}</option>)}</select></label>
          <label>Cover style<select name="cover" defaultValue="lantern">{coverStyles.map((item) => <option key={item} value={item}>{item[0].toUpperCase() + item.slice(1)}</option>)}</select></label>
          <label>Story description<textarea name="description" required minLength={10} maxLength={1200} rows={4} placeholder="A short introduction to your world..." /></label>
          <button className="button button-dark" disabled={creatingSeries} type="submit">{creatingSeries ? "Publishing…" : "Publish series"} <span>↗</span></button>
        </form>

        <form className="studio-form chapter-form" onSubmit={(event) => void createChapter(event)}>
          <div className="form-heading"><span className="step-number">02</span><div><h2>Publish a chapter</h2><p>Add original pages to one of your series.</p></div></div>
          {loading ? <p className="loading-inline">Loading your series…</p> : series.length ? (
            <>
              <label>Series<select value={selectedId} onChange={(event) => setSelectedId(event.target.value)}>{series.map((item) => <option value={item.id} key={item.id}>{item.title}</option>)}</select></label>
              <div className="form-pair"><label>Chapter number<input name="chapterNumber" type="number" min="0.1" step="0.1" defaultValue="1" required /></label><label>Chapter title<input name="chapterTitle" minLength={2} maxLength={100} placeholder="A new beginning" required /></label></div>
              <label>Page images <span className="label-note">JPEG, PNG, or WebP · up to 12 MB each</span><input name="pages" type="file" accept="image/jpeg,image/png,image/webp" multiple /></label>
              <label>Page text <span className="label-note">Optional when using images. Separate pages with a blank line.</span><textarea name="pageCopy" rows={5} placeholder={"The first page of your chapter...\n\nThe next page begins here..."} /></label>
              <button className="button button-dark" disabled={creatingChapter} type="submit">{creatingChapter ? "Uploading & publishing…" : "Publish chapter"} <span>↗</span></button>
              <p className="local-media-note">Only upload artwork you own or are licensed to publish. Images stay in this computer’s <code>data</code> folder; keep a backup.</p>
            </>
          ) : (
            <div className="empty-inline"><p>Create a series first, then its first chapter will appear here.</p><span>Images and page text stay on this device for now.</span></div>
          )}
        </form>
      </div>
      <div className="creator-library">
        <div className="list-heading"><div><p className="eyebrow">YOUR CATALOG</p><h2>Published series</h2></div><span>{series.length} {series.length === 1 ? "series" : "series"}</span></div>
        {series.length ? <div className="studio-series-list">{series.map((item) => <button key={item.id} type="button" className="studio-series-row" onClick={() => onNavigate(`series/${item.id}`)}><Cover series={item} compact /><span><strong>{item.title}</strong><small>{item.genre} · {item.chapterCount} published chapters</small></span><span className="chapter-arrow">↗</span></button>)}</div> : <p className="inline-empty">Your published stories will appear here.</p>}
      </div>
    </section>
  );
}

function CreatorPrompt({ onCreateAccount }: { onCreateAccount: () => void }) {
  return <section className="inner-page prompt-page"><span className="prompt-icon">✳</span><p className="eyebrow">FOR STORYTELLERS</p><h1 className="page-title">Make room for<br />your story<span>.</span></h1><p>Creator accounts can publish series and chapters. Sign out and create an account with the creator option to get started.</p><button className="button button-dark" type="button" onClick={onCreateAccount}>Create a creator account <span>↗</span></button></section>;
}

function AuthDialog({ initialError, onClose, onAuthenticated }: { initialError: string; onClose: () => void; onAuthenticated: (user: User) => void }) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [role, setRole] = useState<Role>("reader");
  const [error, setError] = useState(initialError);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    const data = Object.fromEntries(form.entries());
    try {
      const result = await postJson<{ user: User }>(mode === "login" ? "/api/auth/login" : "/api/auth/register", { ...data, ...(mode === "register" ? { role } : {}) });
      onAuthenticated(result.user);
    } catch (reason) {
      setError(errorText(reason));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <section className="auth-modal" role="dialog" aria-modal="true" aria-labelledby="auth-title">
        <button className="modal-close" type="button" onClick={onClose} aria-label="Close dialog">×</button>
        <a className="brand modal-brand" href="#discover"><span className="brand-mark">P</span><span>panel<span className="brand-dot">.</span></span></a>
        <p className="eyebrow">{mode === "login" ? "GOOD TO HAVE YOU BACK" : "A NEW CHAPTER STARTS HERE"}</p>
        <h2 id="auth-title">{mode === "login" ? "Welcome back." : "Join the story."}</h2>
        <p className="modal-copy">{mode === "login" ? "Sign in to pick up where you left off." : "Save stories, follow your progress, or publish your own."}</p>
        {error && <div className="form-alert" role="alert">{error}</div>}
        <form className="auth-form" onSubmit={(event) => void submit(event)}>
          {mode === "register" && <label>Your name<input name="displayName" autoComplete="name" minLength={2} maxLength={60} required placeholder="How should we call you?" /></label>}
          <label>Email address<input name="email" type="email" autoComplete="email" maxLength={254} required placeholder="you@example.com" /></label>
          <label>Password<input name="password" type="password" autoComplete={mode === "login" ? "current-password" : "new-password"} minLength={mode === "register" ? 10 : undefined} maxLength={128} required placeholder={mode === "register" ? "At least 10 characters" : "Your password"} /></label>
          {mode === "register" && <div className="role-picker" role="group" aria-label="Account type"><button type="button" className={role === "reader" ? "role-option selected" : "role-option"} onClick={() => setRole("reader")}><strong>Reader</strong><small>Save stories &amp; progress</small></button><button type="button" className={role === "creator" ? "role-option selected" : "role-option"} onClick={() => setRole("creator")}><strong>Creator</strong><small>Publish your own work</small></button></div>}
          <button className="button button-dark auth-submit" disabled={busy} type="submit">{busy ? "One moment…" : mode === "login" ? "Sign in" : "Create account"} <span>↗</span></button>
        </form>
        <p className="auth-switch">{mode === "login" ? "New to Panel?" : "Already have an account?"} <button type="button" onClick={() => { setError(""); setMode((current) => current === "login" ? "register" : "login"); }}> {mode === "login" ? "Create an account" : "Sign in"}</button></p>
        <p className="privacy-note">Your account is stored locally on this installation. No external service is contacted.</p>
      </section>
    </div>
  );
}

function LoadingPage() {
  return <section className="inner-page loading-page"><span className="loading-spinner" /><p>Finding your story…</p></section>;
}

function ErrorPage({ message, onBack }: { message: string; onBack: () => void }) {
  return <section className="inner-page error-page"><span className="empty-icon">!</span><h1>We couldn't open that page.</h1><p>{message}</p><button className="button button-dark" type="button" onClick={onBack}>Back to the library</button></section>;
}

function Footer() {
  return <footer className="site-footer"><a className="brand" href="#discover"><span className="brand-mark">P</span><span>panel<span className="brand-dot">.</span></span></a><p>Independent stories, one panel at a time.</p><span>Free to read · Made for creators</span></footer>;
}

export default App;
