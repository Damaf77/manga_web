type WorkerEnv = Cloudflare.Env;

type Role = "reader" | "creator";
type User = { id: string; displayName: string; email: string; role: Role };
type UserRow = { id: string; display_name: string; email: string; role: Role; password_hash?: string };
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
type JsonRecord = Record<string, unknown>;

const passwordIterations = 600_000;
const sessionLifetimeDays = 30;
const maxJsonBytes = 64 * 1024;
const maxImageBytes = 5 * 1024 * 1024;
const maxDailyUploads = 200;
const maxMediaBytes = 8_000_000_000;
const genres = ["Fantasy", "Romance", "Mystery", "Slice of life", "Adventure", "Sci-fi"];
const covers = ["lantern", "afternoon", "case", "sunday", "starling", "almost"];
const imageKeyPattern = /^[a-f0-9-]{36}\.(jpg|png|webp)$/;
const encoder = new TextEncoder();

const seriesQuery = `
  SELECT series.id, series.title, series.slug, series.description, series.genre, series.cover,
    users.display_name AS creator_name,
    COUNT(chapters.id) AS chapter_count
  FROM series
  LEFT JOIN users ON users.id = series.creator_id
  LEFT JOIN chapters ON chapters.series_id = series.id AND chapters.status = 'published'
`;

function json(data: unknown, status = 200, extraHeaders?: HeadersInit) {
  const headers = new Headers(extraHeaders);
  headers.set("Content-Type", "application/json; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("X-Frame-Options", "DENY");
  return new Response(JSON.stringify(data), { status, headers });
}

function failure(status: number, message: string) {
  return json({ error: message }, status);
}

function emptyResponse(status = 204, extraHeaders?: HeadersInit) {
  const headers = new Headers(extraHeaders);
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  headers.set("X-Frame-Options", "DENY");
  return new Response(null, { status, headers });
}

async function readJson(request: Request): Promise<JsonRecord | Response> {
  const text = await request.text();
  if (encoder.encode(text).byteLength > maxJsonBytes) return failure(413, "Request body is too large.");
  try {
    const value: unknown = JSON.parse(text);
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return failure(400, "A JSON object is required.");
    }
    return value as JsonRecord;
  } catch {
    return failure(400, "Request body must be valid JSON.");
  }
}

function isResponse(value: JsonRecord | Response): value is Response {
  return value instanceof Response;
}

function cookieValue(request: Request, name: string) {
  const cookieHeader = request.headers.get("Cookie");
  if (!cookieHeader) return undefined;
  const prefix = `${name}=`;
  const item = cookieHeader.split(";").map((part) => part.trim()).find((part) => part.startsWith(prefix));
  if (!item) return undefined;
  try {
    return decodeURIComponent(item.slice(prefix.length));
  } catch {
    return undefined;
  }
}

function encodeBase64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeBase64Url(value: string) {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return encodeBase64Url(new Uint8Array(digest));
}

async function derivePassword(password: string, salt: Uint8Array, iterations: number) {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    key,
    256,
  );
  return new Uint8Array(bits);
}

async function hashPassword(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await derivePassword(password, salt, passwordIterations);
  return `pbkdf2-sha256$${passwordIterations}$${encodeBase64Url(salt)}$${encodeBase64Url(hash)}`;
}

async function verifyPassword(password: string, stored: string) {
  const [algorithm, iterationValue, saltValue, expectedValue] = stored.split("$");
  const iterations = Number(iterationValue);
  if (algorithm !== "pbkdf2-sha256" || !Number.isInteger(iterations) || iterations < 100_000 || iterations > 1_000_000 ||
      !saltValue || !expectedValue) return false;
  try {
    const expected = decodeBase64Url(expectedValue);
    if (expected.length !== 32) return false;
    const actual = await derivePassword(password, decodeBase64Url(saltValue), iterations);
    let difference = 0;
    for (let index = 0; index < expected.length; index += 1) difference |= expected[index] ^ actual[index];
    return difference === 0;
  } catch {
    return false;
  }
}

function sessionCookie(token: string, request: Request) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return `panel_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${sessionLifetimeDays * 86400}${secure}`;
}

function userFromRow(row: UserRow): User {
  return { id: row.id, displayName: row.display_name, email: row.email, role: row.role };
}

async function currentUser(request: Request, env: WorkerEnv): Promise<User | null> {
  const token = cookieValue(request, "panel_session");
  if (!token) return null;
  const tokenHash = await sha256(token);
  const row = await env.DB.prepare(`
    SELECT users.id, users.display_name, users.email, users.role
    FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > datetime('now')
  `).bind(tokenHash).first<UserRow>();
  return row ? userFromRow(row) : null;
}

async function requiredUser(request: Request, env: WorkerEnv): Promise<User | Response> {
  const user = await currentUser(request, env);
  return user ?? failure(401, "Sign in to continue.");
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

async function listSeries(env: WorkerEnv, search: string, genre: string) {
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
  const result = await env.DB.prepare(`
    ${seriesQuery}
    WHERE ${conditions.join(" AND ")}
    GROUP BY series.id
    ORDER BY series.created_at DESC, series.title
    LIMIT 100
  `).bind(...parameters).all<SeriesRow>();
  return result.results.map(publicSeries);
}

async function register(request: Request, env: WorkerEnv) {
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const displayName = typeof body.displayName === "string" ? body.displayName.trim() : "";
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const role: Role = body.role === "creator" ? "creator" : "reader";

  if (displayName.length < 2 || displayName.length > 60) return failure(400, "Name must be between 2 and 60 characters.");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) return failure(400, "Enter a valid email address.");
  if (password.length < 10 || password.length > 128) return failure(400, "Password must be between 10 and 128 characters.");

  const id = crypto.randomUUID();
  const passwordHash = await hashPassword(password);
  const token = encodeBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  const tokenHash = await sha256(token);
  try {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO users (id, display_name, email, password_hash, role) VALUES (?, ?, ?, ?, ?)")
        .bind(id, displayName, email, passwordHash, role),
      env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, datetime('now', '+30 days'))")
        .bind(tokenHash, id),
    ]);
  } catch (error) {
    if (String(error).includes("UNIQUE constraint failed: users.email")) {
      return failure(409, "An account with that email already exists.");
    }
    throw error;
  }

  return json({ user: { id, displayName, email, role } }, 201, { "Set-Cookie": sessionCookie(token, request) });
}

async function login(request: Request, env: WorkerEnv) {
  const body = await readJson(request);
  if (isResponse(body)) return body;
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const row = await env.DB.prepare("SELECT id, display_name, email, role, password_hash FROM users WHERE email = ?")
    .bind(email).first<UserRow>();
  if (!row?.password_hash || !(await verifyPassword(password, row.password_hash))) {
    return failure(401, "Email or password is incorrect.");
  }

  const token = encodeBase64Url(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, datetime('now', '+30 days'))")
    .bind(await sha256(token), row.id).run();
  return json({ user: userFromRow(row) }, 200, { "Set-Cookie": sessionCookie(token, request) });
}

async function recommendations(request: Request, env: WorkerEnv) {
  const user = await currentUser(request, env);
  let preferredGenre: string | undefined;
  let excludedIds: string[] = [];
  if (user) {
    const favorites = await env.DB.prepare(`
      SELECT series.genre, COUNT(*) AS count
      FROM library_entries JOIN series ON series.id = library_entries.series_id
      WHERE library_entries.user_id = ?
      GROUP BY series.genre ORDER BY count DESC
    `).bind(user.id).all<{ genre: string; count: number }>();
    preferredGenre = favorites.results[0]?.genre;
    const saved = await env.DB.prepare("SELECT series_id FROM library_entries WHERE user_id = ?")
      .bind(user.id).all<{ series_id: string }>();
    excludedIds = saved.results.map((row) => row.series_id);
  }

  const conditions = ["series.status = 'published'"];
  const parameters: string[] = [];
  if (preferredGenre) {
    conditions.push("series.genre = ?");
    parameters.push(preferredGenre);
  }
  if (excludedIds.length) {
    conditions.push(`series.id NOT IN (${excludedIds.map(() => "?").join(",")})`);
    parameters.push(...excludedIds);
  }
  const result = await env.DB.prepare(`
    ${seriesQuery}
    WHERE ${conditions.join(" AND ")}
    GROUP BY series.id
    ORDER BY chapter_count DESC, series.title
    LIMIT 4
  `).bind(...parameters).all<SeriesRow>();
  return json({ recommendations: result.results.map(publicSeries) });
}

async function handleApi(request: Request, env: WorkerEnv): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  if (path === "/api/health" && method === "GET") return json({ status: "ok" });
  if (path === "/api/auth/me" && method === "GET") return json({ user: await currentUser(request, env) });
  if (path === "/api/auth/register" && method === "POST") return register(request, env);
  if (path === "/api/auth/login" && method === "POST") return login(request, env);
  if (path === "/api/auth/logout" && method === "POST") {
    const token = cookieValue(request, "panel_session");
    if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await sha256(token)).run();
    const secure = url.protocol === "https:" ? "; Secure" : "";
    return emptyResponse(204, { "Set-Cookie": `panel_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}` });
  }

  if (path === "/api/series" && method === "GET") {
    const search = (url.searchParams.get("q") ?? "").trim().slice(0, 100);
    const genre = url.searchParams.get("genre") ?? "";
    return json({ series: await listSeries(env, search, genre) });
  }

  const seriesMatch = path.match(/^\/api\/series\/([^/]+)$/);
  if (seriesMatch && method === "GET") {
    const id = decodeURIComponent(seriesMatch[1]);
    const row = await env.DB.prepare(`
      ${seriesQuery}
      WHERE series.id = ? AND series.status = 'published'
      GROUP BY series.id
    `).bind(id).first<SeriesRow>();
    if (!row) return failure(404, "Series not found.");
    const chapters = await env.DB.prepare(`
      SELECT id, title, chapter_number AS chapterNumber, published_at AS publishedAt
      FROM chapters WHERE series_id = ? AND status = 'published'
      ORDER BY chapter_number
    `).bind(row.id).all();
    return json({ series: publicSeries(row), chapters: chapters.results });
  }

  const chapterMatch = path.match(/^\/api\/chapters\/([^/]+)$/);
  if (chapterMatch && method === "GET") {
    const id = decodeURIComponent(chapterMatch[1]);
    const chapter = await env.DB.prepare(`
      SELECT chapters.id, chapters.title, chapters.chapter_number AS chapterNumber,
        chapters.pages_json AS pagesJson, series.id AS seriesId, series.title AS seriesTitle
      FROM chapters JOIN series ON series.id = chapters.series_id
      WHERE chapters.id = ? AND chapters.status = 'published' AND series.status = 'published'
    `).bind(id).first<{
      id: string; title: string; chapterNumber: number; pagesJson: string; seriesId: string; seriesTitle: string;
    }>();
    if (!chapter) return failure(404, "Chapter not found.");
    const { pagesJson, ...metadata } = chapter;
    return json({ chapter: { ...metadata, pages: JSON.parse(pagesJson) as Page[] } });
  }

  if (path === "/api/recommendations" && method === "GET") return recommendations(request, env);

  if (path === "/api/library" && method === "GET") {
    const user = await requiredUser(request, env);
    if (user instanceof Response) return user;
    const result = await env.DB.prepare(`
      ${seriesQuery}
      JOIN library_entries ON library_entries.series_id = series.id
      WHERE series.status = 'published' AND library_entries.user_id = ?
      GROUP BY series.id ORDER BY library_entries.created_at DESC
    `).bind(user.id).all<SeriesRow>();
    return json({ series: result.results.map(publicSeries) });
  }

  const libraryMatch = path.match(/^\/api\/library\/([^/]+)$/);
  if (libraryMatch && (method === "POST" || method === "DELETE")) {
    const user = await requiredUser(request, env);
    if (user instanceof Response) return user;
    const seriesId = decodeURIComponent(libraryMatch[1]);
    if (method === "DELETE") {
      await env.DB.prepare("DELETE FROM library_entries WHERE user_id = ? AND series_id = ?").bind(user.id, seriesId).run();
      return emptyResponse();
    }
    const series = await env.DB.prepare("SELECT id FROM series WHERE id = ? AND status = 'published'")
      .bind(seriesId).first<{ id: string }>();
    if (!series) return failure(404, "Series not found.");
    await env.DB.prepare("INSERT OR IGNORE INTO library_entries (user_id, series_id) VALUES (?, ?)")
      .bind(user.id, seriesId).run();
    return emptyResponse();
  }

  const progressMatch = path.match(/^\/api\/progress\/([^/]+)$/);
  if (progressMatch && (method === "GET" || method === "PUT")) {
    const user = await requiredUser(request, env);
    if (user instanceof Response) return user;
    const chapterId = decodeURIComponent(progressMatch[1]);
    if (method === "GET") {
      const progress = await env.DB.prepare("SELECT page_number AS pageNumber FROM reading_progress WHERE user_id = ? AND chapter_id = ?")
        .bind(user.id, chapterId).first<{ pageNumber: number }>();
      return json({ pageNumber: progress?.pageNumber ?? 0 });
    }
    const body = await readJson(request);
    if (isResponse(body)) return body;
    const pageNumber = body.pageNumber;
    const chapter = await env.DB.prepare(`
      SELECT chapters.id, chapters.pages_json FROM chapters JOIN series ON series.id = chapters.series_id
      WHERE chapters.id = ? AND chapters.status = 'published' AND series.status = 'published'
    `).bind(chapterId).first<{ id: string; pages_json: string }>();
    if (!chapter || !Number.isInteger(pageNumber) || (pageNumber as number) < 0 ||
        (pageNumber as number) >= (JSON.parse(chapter.pages_json) as Page[]).length) {
      return failure(400, "Invalid reading progress.");
    }
    await env.DB.prepare(`
      INSERT INTO reading_progress (user_id, chapter_id, page_number, updated_at)
      VALUES (?, ?, ?, datetime('now'))
      ON CONFLICT(user_id, chapter_id) DO UPDATE SET page_number = excluded.page_number, updated_at = datetime('now')
    `).bind(user.id, chapter.id, pageNumber).run();
    return emptyResponse();
  }

  if (path === "/api/creator/series" && method === "GET") {
    const user = await requiredUser(request, env);
    if (user instanceof Response) return user;
    if (user.role !== "creator") return failure(403, "A creator account is required for publishing.");
    const result = await env.DB.prepare(`
      SELECT series.id, series.title, series.slug, series.description, series.genre, series.cover,
        users.display_name AS creator_name, COUNT(chapters.id) AS chapter_count
      FROM series LEFT JOIN users ON users.id = series.creator_id
      LEFT JOIN chapters ON chapters.series_id = series.id
      WHERE series.creator_id = ? GROUP BY series.id ORDER BY series.created_at DESC
    `).bind(user.id).all<SeriesRow>();
    return json({ series: result.results.map(publicSeries) });
  }

  if (path === "/api/creator/series" && method === "POST") {
    const user = await requiredUser(request, env);
    if (user instanceof Response) return user;
    if (user.role !== "creator") return failure(403, "A creator account is required for publishing.");
    const body = await readJson(request);
    if (isResponse(body)) return body;
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const description = typeof body.description === "string" ? body.description.trim() : "";
    const genre = typeof body.genre === "string" ? body.genre : "";
    const cover = typeof body.cover === "string" ? body.cover : "";
    if (title.length < 2 || title.length > 100 || description.length < 10 || description.length > 1200 ||
        !genres.includes(genre) || !covers.includes(cover)) {
      return failure(400, "Provide a title, a 10–1200 character description, a supported genre, and a cover style.");
    }

    const id = crypto.randomUUID();
    const slugBase = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 70) || "story";
    const slug = `${slugBase}-${id.slice(0, 8)}`;
    await env.DB.prepare(`
      INSERT INTO series (id, creator_id, title, slug, description, genre, cover, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'published')
    `).bind(id, user.id, title, slug, description, genre, cover).run();
    return json({
      series: { id, title, slug, description, genre, cover, creatorName: user.displayName, chapterCount: 0 },
    }, 201);
  }

  const creatorUpload = path === "/api/creator/uploads" && method === "POST";
  if (creatorUpload) {
    const user = await requiredUser(request, env);
    if (user instanceof Response) return user;
    if (user.role !== "creator") return failure(403, "A creator account is required for publishing.");
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return failure(400, "Upload one image in JPEG, PNG, or WebP format.");
    }
    const file = form.get("page");
    if (!(file instanceof File)) return failure(400, "Choose an image to upload.");
    if (file.size < 12 || file.size > maxImageBytes) return failure(413, "Image size must be between 12 bytes and 5 MB.");
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      return failure(400, "Only JPEG, PNG, and WebP images are supported.");
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const isPng = bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte);
    const isJpeg = bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    const isWebp = bytes.length >= 12 && String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
      String.fromCharCode(...bytes.slice(8, 12)) === "WEBP";
    if (!isPng && !isJpeg && !isWebp) return failure(400, "The uploaded file is not a valid JPEG, PNG, or WebP image.");

    const today = new Date().toISOString().slice(0, 10);
    const reservation = await env.DB.prepare(`
      UPDATE account_limits
      SET day = ?,
        daily_uploads = CASE WHEN day = ? THEN daily_uploads + 1 ELSE 1 END,
        used_bytes = used_bytes + ?
      WHERE id = 'global'
        AND (day <> ? OR daily_uploads < ?)
        AND used_bytes + ? <= ?
      RETURNING day, daily_uploads AS dailyUploads, used_bytes AS usedBytes
    `).bind(today, today, file.size, today, maxDailyUploads, file.size, maxMediaBytes)
      .first<{ day: string; dailyUploads: number; usedBytes: number }>();
    if (!reservation) {
      const current = await env.DB.prepare("SELECT day, daily_uploads AS dailyUploads, used_bytes AS usedBytes FROM account_limits WHERE id = 'global'")
        .first<{ day: string; dailyUploads: number; usedBytes: number }>();
      if (current && current.usedBytes + file.size > maxMediaBytes) {
        return failure(507, "The free media storage limit has been reached.");
      }
      if (current?.day === today && current.dailyUploads >= maxDailyUploads) {
        return failure(429, "The daily free upload limit has been reached. Try again tomorrow.");
      }
      return failure(503, "Uploads are temporarily unavailable. Please try again.");
    }

    const extension = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
    const key = `${crypto.randomUUID()}.${extension}`;
    try {
      await env.MEDIA.put(key, bytes, {
        httpMetadata: { contentType: file.type, cacheControl: "public, max-age=31536000, immutable" },
        customMetadata: { ownerId: user.id },
      });
    } catch (error) {
      await env.DB.prepare(`
        UPDATE account_limits
        SET daily_uploads = CASE WHEN day = ? THEN MAX(0, daily_uploads - 1) ELSE daily_uploads END,
          used_bytes = MAX(0, used_bytes - ?)
        WHERE id = 'global'
      `).bind(today, file.size).run();
      throw error;
    }
    return json({ imageUrl: `/media/${key}` }, 201);
  }

  const creatorChapterMatch = path.match(/^\/api\/creator\/series\/([^/]+)\/chapters$/);
  if (creatorChapterMatch && method === "POST") {
    const user = await requiredUser(request, env);
    if (user instanceof Response) return user;
    if (user.role !== "creator") return failure(403, "A creator account is required for publishing.");
    const body = await readJson(request);
    if (isResponse(body)) return body;
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const chapterNumber = body.chapterNumber;
    const pages = body.pages;
    const seriesId = decodeURIComponent(creatorChapterMatch[1]);
    const series = await env.DB.prepare("SELECT id FROM series WHERE id = ? AND creator_id = ?")
      .bind(seriesId, user.id).first<{ id: string }>();
    if (!series) return failure(404, "Your series could not be found.");
    if (title.length < 2 || title.length > 100 || typeof chapterNumber !== "number" || !Number.isFinite(chapterNumber) ||
        chapterNumber <= 0 || !Array.isArray(pages) || pages.length < 1 || pages.length > 40 ||
        pages.some((page) => !page || typeof page !== "object" || typeof page.text !== "string" || page.text.length > 1500 ||
          (page.imageUrl !== undefined && (typeof page.imageUrl !== "string" || !/^\/media\/[a-f0-9-]{36}\.(jpg|png|webp)$/.test(page.imageUrl))) ||
          (!page.text.trim() && !page.imageUrl))) {
      return failure(400, "Add a chapter title, positive chapter number, and 1–40 pages with text or an uploaded image.");
    }

    const cleanPages: Page[] = [];
    for (let index = 0; index < pages.length; index += 1) {
      const page = pages[index] as { text: string; imageUrl?: string };
      if (page.imageUrl) {
        const key = page.imageUrl.slice("/media/".length);
        const uploaded = await env.MEDIA.head(key);
        if (!uploaded || uploaded.customMetadata?.ownerId !== user.id) {
          return failure(400, "Each page image must be uploaded by this creator account.");
        }
      }
      cleanPages.push({
        text: page.text.trim(),
        scene: ["dawn", "gold", "night"][index % 3],
        ...(page.imageUrl ? { imageUrl: page.imageUrl } : {}),
      });
    }

    const id = crypto.randomUUID();
    try {
      await env.DB.prepare(`
        INSERT INTO chapters (id, series_id, title, chapter_number, pages_json, status, published_at)
        VALUES (?, ?, ?, ?, ?, 'published', datetime('now'))
      `).bind(id, seriesId, title, chapterNumber, JSON.stringify(cleanPages)).run();
    } catch (error) {
      if (String(error).includes("UNIQUE constraint failed: chapters.series_id, chapters.chapter_number")) {
        return failure(409, "That chapter number is already in this series.");
      }
      throw error;
    }
    return json({ chapter: { id, title, chapterNumber, pageCount: cleanPages.length } }, 201);
  }

  return failure(404, "API endpoint not found.");
}

async function handleMedia(request: Request, env: WorkerEnv): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed.", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const key = new URL(request.url).pathname.slice("/media/".length);
  if (!imageKeyPattern.test(key)) return new Response("Not found.", { status: 404 });
  const object = await env.MEDIA.get(key);
  if (!object) return new Response("Not found.", { status: 404 });
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("ETag", object.httpEtag);
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("X-Frame-Options", "DENY");
  return new Response(request.method === "HEAD" ? null : object.body, { headers });
}

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
        return await handleApi(request, env);
      }
      if (url.pathname.startsWith("/media/")) {
        return await handleMedia(request, env);
      }
      return new Response("Not found.", { status: 404 });
    } catch (error) {
      console.error("Worker request failed:", error);
      return failure(500, "Something went wrong. Please try again.");
    }
  },
} satisfies ExportedHandler<WorkerEnv>;
