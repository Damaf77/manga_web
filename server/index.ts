import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import express, { type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import Database from "better-sqlite3";

const scrypt = promisify(crypto.scrypt);
const app = express();
const port = Number(process.env.PORT ?? 4000);
const dataDirectory = path.dirname(process.env.DATABASE_PATH ?? path.join(process.cwd(), "data", "panel.sqlite"));
const mediaDirectory = path.join(dataDirectory, "media");
fs.mkdirSync(dataDirectory, { recursive: true });
fs.mkdirSync(mediaDirectory, { recursive: true });

const database = new Database(process.env.DATABASE_PATH ?? path.join(dataDirectory, "panel.sqlite"));
database.pragma("journal_mode = WAL");
database.exec(fs.readFileSync(path.join(process.cwd(), "server", "schema.sql"), "utf8"));

type Role = "reader" | "creator";
type User = { id: string; displayName: string; email: string; role: Role };
type SeriesRow = {
  id: string;
  title: string;
  slug: string;
  description: string;
  genre: string;
  cover: string;
  creator_name: string | null;
  chapter_count: number;
};
type Page = { text: string; scene: string; imageUrl?: string };

const genres = ["Fantasy", "Romance", "Mystery", "Slice of life", "Adventure", "Sci-fi"];
const covers = ["lantern", "afternoon", "case", "sunday", "starling", "almost"];
const imageUpload = multer({
  storage: multer.diskStorage({
    destination: mediaDirectory,
    filename: (_request, file, callback) => {
      const extension = file.mimetype === "image/png" ? ".png" : file.mimetype === "image/webp" ? ".webp" : ".jpg";
      callback(null, `${crypto.randomUUID()}${extension}`);
    },
  }),
  fileFilter: (_request, file, callback) => {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.mimetype)) {
      callback(new Error("Only JPEG, PNG, and WebP images are supported."));
      return;
    }
    callback(null, true);
  },
  limits: { fileSize: 12 * 1024 * 1024, files: 1 },
});

function seedCatalog() {
  const existing = database.prepare("SELECT COUNT(*) AS count FROM series").get() as { count: number };
  if (existing.count > 0) return;

  const stories = [
    { title: "The Last Lantern", slug: "the-last-lantern", genre: "Fantasy", cover: "lantern", description: "A young keeper follows a wandering light through a valley where the stars have gone missing.", chapterTitle: "The Light in the Pines", pages: ["The last lantern in the valley was never supposed to go out.", "When it did, a new star appeared between the trees.", "Mira picked up her coat. Someone had to find where it came from."] },
    { title: "A Blue Afternoon", slug: "a-blue-afternoon", genre: "Romance", cover: "afternoon", description: "Two classmates keep missing the same train, until one rainy afternoon changes their routine.", chapterTitle: "The 4:18 Train", pages: ["The 4:18 was late again. Sora didn't mind the rain.", "Across the platform, someone was reading the same book.", "Their train arrived. Neither of them got on."] },
    { title: "The Quiet Case", slug: "the-quiet-case", genre: "Mystery", cover: "case", description: "An observant bookstore clerk notices that one book has been returned every day for a week.", chapterTitle: "A Book Returned", pages: ["Every morning, the blue book was back on the return cart.", "No name. No note. Just a pressed camellia between the pages.", "On Friday, Emi waited to see who would bring it in."] },
    { title: "Sunday at Nami's", slug: "sunday-at-namis", genre: "Slice of life", cover: "sunday", description: "A tiny seaside café brings its regulars together for slow Sundays and second chances.", chapterTitle: "The First Cup", pages: ["Nami opened the café before the sun came up.", "The old radio crackled, the kettle sighed, and the doorbell rang.", "“Same as last week?” she asked. “Today, let's try something new.”"] },
    { title: "Starling & Stone", slug: "starling-and-stone", genre: "Adventure", cover: "starling", description: "A mapmaker and a runaway apprentice set out to find a city that moves every night.", chapterTitle: "The Moving Map", pages: ["The map had changed while Jun slept.", "Mountains crossed out. A silver road drawn in their place.", "By sunrise, the road was already moving."] },
    { title: "Almost, Maybe", slug: "almost-maybe", genre: "Romance", cover: "almost", description: "A pair of neighbors trade small favors, handwritten notes, and the courage to say hello.", chapterTitle: "A Note on the Door", pages: ["The note was folded into a tiny paper crane.", "“I borrowed your umbrella. I promise to return it.”", "At the bottom: “Coffee as an apology?”"] },
  ];

  const insertSeries = database.prepare(
    "INSERT INTO series (id, title, slug, description, genre, cover, status) VALUES (?, ?, ?, ?, ?, ?, 'published')",
  );
  const insertChapter = database.prepare(
    "INSERT INTO chapters (id, series_id, title, chapter_number, pages_json, status, published_at) VALUES (?, ?, ?, 1, ?, 'published', datetime('now'))",
  );

  const seed = database.transaction(() => {
    for (const story of stories) {
      const seriesId = crypto.randomUUID();
      insertSeries.run(seriesId, story.title, story.slug, story.description, story.genre, story.cover);
      insertChapter.run(crypto.randomUUID(), seriesId, story.chapterTitle, JSON.stringify(story.pages.map((text, index) => ({
        text,
        scene: ["dawn", "gold", "night"][index % 3],
      } satisfies Page))));
    }
  });
  seed();
}

seedCatalog();
database.prepare("DELETE FROM sessions WHERE expires_at <= datetime('now')").run();

app.disable("x-powered-by");
app.use(express.json({ limit: "64kb" }));
app.use("/api", (_request, response, next) => {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  response.setHeader("X-Frame-Options", "DENY");
  next();
});

function cookieValue(request: Request, name: string) {
  const cookieHeader = request.headers.cookie;
  if (!cookieHeader) return undefined;
  const prefix = `${name}=`;
  const item = cookieHeader.split(";").map((part) => part.trim()).find((part) => part.startsWith(prefix));
  return item ? decodeURIComponent(item.slice(prefix.length)) : undefined;
}

function currentUser(request: Request): User | null {
  const token = cookieValue(request, "panel_session");
  if (!token) return null;
  const session = database.prepare(`
    SELECT users.id, users.display_name, users.email, users.role
    FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > datetime('now')
  `).get(crypto.createHash("sha256").update(token).digest("hex")) as
    | { id: string; display_name: string; email: string; role: Role }
    | undefined;
  if (!session) return null;
  return { id: session.id, displayName: session.display_name, email: session.email, role: session.role };
}

function requireUser(request: Request, response: Response, next: NextFunction) {
  const user = currentUser(request);
  if (!user) {
    response.status(401).json({ error: "Sign in to continue." });
    return;
  }
  response.locals.user = user;
  next();
}

function requireCreator(request: Request, response: Response, next: NextFunction) {
  requireUser(request, response, () => {
    const user = response.locals.user as User;
    if (user.role !== "creator") {
      response.status(403).json({ error: "A creator account is required for publishing." });
      return;
    }
    next();
  });
}

function safeUser(request: Request): User | null {
  return currentUser(request);
}

function hashToken(token: string) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

async function hashPassword(password: string) {
  const salt = crypto.randomBytes(16).toString("base64url");
  const key = await scrypt(password, salt, 64) as Buffer;
  return `${salt}.${key.toString("base64url")}`;
}

async function verifyPassword(password: string, stored: string) {
  const [salt, encodedKey] = stored.split(".");
  if (!salt || !encodedKey) return false;
  const expected = Buffer.from(encodedKey, "base64url");
  const actual = await scrypt(password, salt, expected.length) as Buffer;
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function setSessionCookie(response: Response, token: string) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  response.setHeader("Set-Cookie", `panel_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000${secure}`);
}

function clearSessionCookie(response: Response) {
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  response.setHeader("Set-Cookie", `panel_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`);
}

function publicSeries(row: SeriesRow) {
  return {
    id: row.id,
    title: row.title,
    slug: row.slug,
    description: row.description,
    genre: row.genre,
    cover: row.cover,
    creatorName: row.creator_name ?? "Panel Originals",
    chapterCount: row.chapter_count,
  };
}

const seriesQuery = `
  SELECT series.id, series.title, series.slug, series.description, series.genre, series.cover,
    users.display_name AS creator_name,
    COUNT(chapters.id) AS chapter_count
  FROM series
  LEFT JOIN users ON users.id = series.creator_id
  LEFT JOIN chapters ON chapters.series_id = series.id AND chapters.status = 'published'
`;

app.get("/api/health", (_request, response) => response.json({ status: "ok" }));

app.get("/api/auth/me", (request, response) => response.json({ user: safeUser(request) }));

app.post("/api/auth/register", async (request, response, next) => {
  try {
    const displayName = typeof request.body.displayName === "string" ? request.body.displayName.trim() : "";
    const email = typeof request.body.email === "string" ? request.body.email.trim().toLowerCase() : "";
    const password = typeof request.body.password === "string" ? request.body.password : "";
    const role: Role = request.body.role === "creator" ? "creator" : "reader";

    if (displayName.length < 2 || displayName.length > 60) {
      response.status(400).json({ error: "Name must be between 2 and 60 characters." });
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      response.status(400).json({ error: "Enter a valid email address." });
      return;
    }
    if (password.length < 10 || password.length > 128) {
      response.status(400).json({ error: "Password must be between 10 and 128 characters." });
      return;
    }

    const id = crypto.randomUUID();
    const passwordHash = await hashPassword(password);
    database.prepare("INSERT INTO users (id, display_name, email, password_hash, role) VALUES (?, ?, ?, ?, ?)")
      .run(id, displayName, email, passwordHash, role);

    const token = crypto.randomBytes(32).toString("base64url");
    database.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, datetime('now', '+30 days'))")
      .run(hashToken(token), id);
    setSessionCookie(response, token);
    response.status(201).json({ user: { id, displayName, email, role } });
  } catch (error) {
    if (error instanceof Error && error.message.includes("UNIQUE constraint failed: users.email")) {
      response.status(409).json({ error: "An account with that email already exists." });
      return;
    }
    next(error);
  }
});

app.post("/api/auth/login", async (request, response, next) => {
  try {
    const email = typeof request.body.email === "string" ? request.body.email.trim().toLowerCase() : "";
    const password = typeof request.body.password === "string" ? request.body.password : "";
    const account = database.prepare("SELECT id, display_name, email, role, password_hash FROM users WHERE email = ?")
      .get(email) as { id: string; display_name: string; email: string; role: Role; password_hash: string } | undefined;

    if (!account || !(await verifyPassword(password, account.password_hash))) {
      response.status(401).json({ error: "Email or password is incorrect." });
      return;
    }

    const token = crypto.randomBytes(32).toString("base64url");
    database.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, datetime('now', '+30 days'))")
      .run(hashToken(token), account.id);
    setSessionCookie(response, token);
    response.json({ user: { id: account.id, displayName: account.display_name, email: account.email, role: account.role } });
  } catch (error) {
    next(error);
  }
});

app.post("/api/auth/logout", (request, response) => {
  const token = cookieValue(request, "panel_session");
  if (token) database.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
  clearSessionCookie(response);
  response.status(204).end();
});

app.get("/api/series", (request, response) => {
  const search = typeof request.query.q === "string" ? request.query.q.trim().slice(0, 100) : "";
  const genre = typeof request.query.genre === "string" ? request.query.genre : "";
  const conditions = ["series.status = 'published'"];
  const parameters: string[] = [];
  if (search) {
    conditions.push("(series.title LIKE ? OR series.description LIKE ?)");
    parameters.push(`%${search}%`, `%${search}%`);
  }
  if (genres.includes(genre)) {
    conditions.push("series.genre = ?");
    parameters.push(genre);
  }
  const rows = database.prepare(`${seriesQuery} WHERE ${conditions.join(" AND ")} GROUP BY series.id ORDER BY series.created_at DESC, series.title`)
    .all(...parameters) as SeriesRow[];
  response.json({ series: rows.map(publicSeries) });
});

app.get("/api/series/:id", (request, response) => {
  const row = database.prepare(`${seriesQuery}
    WHERE series.id = ? AND series.status = 'published'
    GROUP BY series.id
  `).get(request.params.id) as SeriesRow | undefined;
  if (!row) {
    response.status(404).json({ error: "Series not found." });
    return;
  }

  const chapters = database.prepare(`
    SELECT id, title, chapter_number AS chapterNumber, published_at AS publishedAt
    FROM chapters WHERE series_id = ? AND status = 'published'
    ORDER BY chapter_number
  `).all(row.id);
  response.json({ series: publicSeries(row), chapters });
});

app.get("/api/chapters/:id", (request, response) => {
  const chapter = database.prepare(`
    SELECT chapters.id, chapters.title, chapters.chapter_number AS chapterNumber,
      chapters.pages_json AS pagesJson, series.id AS seriesId, series.title AS seriesTitle
    FROM chapters JOIN series ON series.id = chapters.series_id
    WHERE chapters.id = ? AND chapters.status = 'published' AND series.status = 'published'
  `).get(request.params.id) as {
    id: string; title: string; chapterNumber: number; pagesJson: string; seriesId: string; seriesTitle: string;
  } | undefined;
  if (!chapter) {
    response.status(404).json({ error: "Chapter not found." });
    return;
  }
  const { pagesJson, ...metadata } = chapter;
  response.json({ chapter: { ...metadata, pages: JSON.parse(pagesJson) as Page[] } });
});

app.post("/api/creator/uploads", requireCreator, (request, response, next) => {
  imageUpload.single("page")(request, response, (error) => {
    if (error) {
      if (error instanceof multer.MulterError) {
        response.status(error.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({ error: "Upload one image up to 12 MB in JPEG, PNG, or WebP format." });
        return;
      }
      response.status(400).json({ error: error.message });
      return;
    }
    if (!request.file) {
      response.status(400).json({ error: "Choose an image to upload." });
      return;
    }

    void (async () => {
      const filePath = request.file!.path;
      const handle = await fs.promises.open(filePath, "r");
      const header = Buffer.alloc(12);
      await handle.read(header, 0, header.length, 0);
      await handle.close();
      const isPng = header.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      const isJpeg = header[0] === 255 && header[1] === 216 && header[2] === 255;
      const isWebp = header.toString("ascii", 0, 4) === "RIFF" && header.toString("ascii", 8, 12) === "WEBP";
      if (!isPng && !isJpeg && !isWebp) {
        await fs.promises.unlink(filePath);
        response.status(400).json({ error: "The uploaded file is not a valid JPEG, PNG, or WebP image." });
        return;
      }
      response.status(201).json({ imageUrl: `/media/${request.file!.filename}` });
    })().catch(next);
  });
});

app.get("/api/recommendations", (request, response) => {
  const user = currentUser(request);
  const favoriteGenres = user
    ? database.prepare(`
        SELECT series.genre, COUNT(*) AS count
        FROM library_entries JOIN series ON series.id = library_entries.series_id
        WHERE library_entries.user_id = ?
        GROUP BY series.genre ORDER BY count DESC
      `).all(user.id) as { genre: string; count: number }[]
    : [];
  const excludeIds = user
    ? database.prepare("SELECT series_id FROM library_entries WHERE user_id = ?").all(user.id).map((row) => (row as { series_id: string }).series_id)
    : [];
  const conditions = ["series.status = 'published'"];
  const params: (string | number)[] = [];
  if (favoriteGenres.length > 0) {
    conditions.push("series.genre = ?");
    params.push(favoriteGenres[0].genre);
  }
  if (excludeIds.length > 0) {
    conditions.push(`series.id NOT IN (${excludeIds.map(() => "?").join(",")})`);
    params.push(...excludeIds);
  }
  const rows = database.prepare(`${seriesQuery} WHERE ${conditions.join(" AND ")} GROUP BY series.id ORDER BY chapter_count DESC, series.title LIMIT 4`)
    .all(...params) as SeriesRow[];
  response.json({ recommendations: rows.map(publicSeries) });
});

app.get("/api/library", requireUser, (_request, response) => {
  const user = response.locals.user as User;
  const rows = database.prepare(`
    ${seriesQuery}
    JOIN library_entries ON library_entries.series_id = series.id
    WHERE series.status = 'published' AND library_entries.user_id = ?
    GROUP BY series.id ORDER BY library_entries.created_at DESC
  `).all(user.id) as SeriesRow[];
  response.json({ series: rows.map(publicSeries) });
});

app.post("/api/library/:seriesId", requireUser, (request, response) => {
  const user = response.locals.user as User;
  const series = database.prepare("SELECT id FROM series WHERE id = ? AND status = 'published'").get(request.params.seriesId);
  if (!series) {
    response.status(404).json({ error: "Series not found." });
    return;
  }
  database.prepare("INSERT OR IGNORE INTO library_entries (user_id, series_id) VALUES (?, ?)").run(user.id, request.params.seriesId);
  response.status(204).end();
});

app.delete("/api/library/:seriesId", requireUser, (request, response) => {
  const user = response.locals.user as User;
  database.prepare("DELETE FROM library_entries WHERE user_id = ? AND series_id = ?").run(user.id, request.params.seriesId);
  response.status(204).end();
});

app.get("/api/progress/:chapterId", requireUser, (request, response) => {
  const user = response.locals.user as User;
  const progress = database.prepare("SELECT page_number AS pageNumber FROM reading_progress WHERE user_id = ? AND chapter_id = ?")
    .get(user.id, request.params.chapterId);
  response.json({ pageNumber: (progress as { pageNumber: number } | undefined)?.pageNumber ?? 0 });
});

app.put("/api/progress/:chapterId", requireUser, (request, response) => {
  const user = response.locals.user as User;
  const pageNumber = request.body.pageNumber;
  const chapter = database.prepare(`
    SELECT chapters.id, chapters.pages_json FROM chapters JOIN series ON series.id = chapters.series_id
    WHERE chapters.id = ? AND chapters.status = 'published' AND series.status = 'published'
  `).get(request.params.chapterId) as { id: string; pages_json: string } | undefined;
  if (!chapter || !Number.isInteger(pageNumber) || pageNumber < 0 || pageNumber >= (JSON.parse(chapter.pages_json) as Page[]).length) {
    response.status(400).json({ error: "Invalid reading progress." });
    return;
  }
  database.prepare(`
    INSERT INTO reading_progress (user_id, chapter_id, page_number, updated_at)
    VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(user_id, chapter_id) DO UPDATE SET page_number = excluded.page_number, updated_at = datetime('now')
  `).run(user.id, chapter.id, pageNumber);
  response.status(204).end();
});

app.get("/api/creator/series", requireCreator, (_request, response) => {
  const user = response.locals.user as User;
  const rows = database.prepare(`
    SELECT series.id, series.title, series.slug, series.description, series.genre, series.cover,
      users.display_name AS creator_name, COUNT(chapters.id) AS chapter_count
    FROM series LEFT JOIN users ON users.id = series.creator_id
    LEFT JOIN chapters ON chapters.series_id = series.id
    WHERE series.creator_id = ? GROUP BY series.id ORDER BY series.created_at DESC
  `).all(user.id) as SeriesRow[];
  response.json({ series: rows.map(publicSeries) });
});

app.post("/api/creator/series", requireCreator, (request, response) => {
  const user = response.locals.user as User;
  const title = typeof request.body.title === "string" ? request.body.title.trim() : "";
  const description = typeof request.body.description === "string" ? request.body.description.trim() : "";
  const genre = typeof request.body.genre === "string" ? request.body.genre : "";
  const cover = typeof request.body.cover === "string" ? request.body.cover : "";

  if (title.length < 2 || title.length > 100 || description.length < 10 || description.length > 1200 || !genres.includes(genre) || !covers.includes(cover)) {
    response.status(400).json({ error: "Provide a title, a 10–1200 character description, a supported genre, and a cover style." });
    return;
  }

  const id = crypto.randomUUID();
  const slugBase = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 70) || "story";
  const slug = `${slugBase}-${id.slice(0, 8)}`;
  database.prepare(`
    INSERT INTO series (id, creator_id, title, slug, description, genre, cover, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'published')
  `).run(id, user.id, title, slug, description, genre, cover);
  response.status(201).json({ series: { id, title, slug, description, genre, cover, creatorName: user.displayName, chapterCount: 0 } });
});

app.post("/api/creator/series/:seriesId/chapters", requireCreator, (request, response) => {
  const user = response.locals.user as User;
  const title = typeof request.body.title === "string" ? request.body.title.trim() : "";
  const chapterNumber = request.body.chapterNumber;
  const pages = request.body.pages;
  const series = database.prepare("SELECT id FROM series WHERE id = ? AND creator_id = ?")
    .get(request.params.seriesId, user.id);
  if (!series) {
    response.status(404).json({ error: "Your series could not be found." });
    return;
  }
  if (title.length < 2 || title.length > 100 || !Number.isFinite(chapterNumber) || chapterNumber <= 0 ||
      !Array.isArray(pages) || pages.length < 1 || pages.length > 40 ||
      pages.some((page) => !page || typeof page !== "object" || typeof page.text !== "string" || page.text.length > 1500 ||
        (page.imageUrl !== undefined && (typeof page.imageUrl !== "string" || !/^\/media\/[a-f0-9-]+\.(jpg|png|webp)$/.test(page.imageUrl))) ||
        (!page.text.trim() && !page.imageUrl))) {
    response.status(400).json({ error: "Add a chapter title, positive chapter number, and 1–40 pages with text or an uploaded image." });
    return;
  }

  try {
    const id = crypto.randomUUID();
    const cleanPages = pages.map((page: { text: string; imageUrl?: string }, index: number) => ({
      text: page.text.trim(),
      scene: ["dawn", "gold", "night"][index % 3],
      ...(page.imageUrl ? { imageUrl: page.imageUrl } : {}),
    }));
    database.prepare(`
      INSERT INTO chapters (id, series_id, title, chapter_number, pages_json, status, published_at)
      VALUES (?, ?, ?, ?, ?, 'published', datetime('now'))
    `).run(id, request.params.seriesId, title, chapterNumber, JSON.stringify(cleanPages));
    response.status(201).json({ chapter: { id, title, chapterNumber, pageCount: cleanPages.length } });
  } catch (error) {
    if (error instanceof Error && error.message.includes("UNIQUE constraint failed: chapters.series_id, chapters.chapter_number")) {
      response.status(409).json({ error: "That chapter number is already in this series." });
      return;
    }
    throw error;
  }
});

app.use("/api", (_request, response) => response.status(404).json({ error: "API endpoint not found." }));
app.use("/media", express.static(mediaDirectory, { maxAge: "1y", immutable: true, fallthrough: false }));

const rootDirectory = path.resolve(process.cwd());
app.use(express.static(path.join(rootDirectory, "dist")));
app.get("/{*path}", (_request, response, next) => {
  response.sendFile(path.join(rootDirectory, "dist", "index.html"), (error) => {
    if (error) next(error);
  });
});

app.use((error: unknown, _request: Request, response: Response, _next: NextFunction) => {
  console.error(error);
  if (response.headersSent) return;
  const status = typeof error === "object" && error !== null && "status" in error &&
    typeof error.status === "number" && error.status >= 400 && error.status < 600 ? error.status : 500;
  const message = status >= 500 ? "Something went wrong. Please try again." : status === 404 ? "The requested resource could not be found." : "The request could not be processed.";
  response.status(status).json({ error: message });
});

app.listen(port, "127.0.0.1", () => {
  console.log(`Panel API and web server listening on http://127.0.0.1:${port}`);
});
