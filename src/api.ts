export type Role = "reader" | "creator";
export type Genre = "Fantasy" | "Romance" | "Mystery" | "Slice of life" | "Adventure" | "Sci-fi";

export interface User {
  id: string;
  displayName: string;
  email: string;
  role: Role;
}

export interface Series {
  id: string;
  title: string;
  slug: string;
  description: string;
  genre: Genre;
  cover: string;
  creatorName: string;
  chapterCount: number;
}

export interface ChapterSummary {
  id: string;
  title: string;
  chapterNumber: number;
  publishedAt: string;
}

export interface Chapter extends Omit<ChapterSummary, "publishedAt"> {
  seriesId: string;
  seriesTitle: string;
  pages: { text: string; scene: string; imageUrl?: string }[];
}

export class ApiError extends Error {
  constructor(message: string, public readonly status: number) {
    super(message);
    this.name = "ApiError";
  }
}

export async function api<T>(url: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !(options.body instanceof FormData)) headers.set("Content-Type", "application/json");
  const response = await fetch(url, { ...options, headers, credentials: "same-origin" });
  if (response.status === 204) return undefined as T;

  const result = await response.json() as { error?: string } & T;
  if (!response.ok) throw new ApiError(result.error ?? `Request failed (${response.status}).`, response.status);
  return result;
}

export function postJson<T>(url: string, body: unknown) {
  return api<T>(url, { method: "POST", body: JSON.stringify(body) });
}

export async function uploadPageImage(file: File): Promise<string> {
  const body = new FormData();
  body.append("page", file);
  const result = await api<{ imageUrl: string }>("/api/creator/uploads", { method: "POST", body });
  return result.imageUrl;
}
