export interface Drama { dramaId: string; title: string; summary: string; posterUrl: string; episodeCount: number; readyEpisodeCount: number; tags: string[]; addedAt?: string; }
export interface Subtitle { lang: string; label: string; url: string; }
export interface Episode { episodeId: string; episodeNumber: number; season: number; title: string; ready: boolean; durationSec: number; thumbnailUrl: string; subtitles: Subtitle[]; }
export interface DramaDetail extends Drama { episodes: Episode[]; }
export interface HistoryItem { dramaId: string; dramaTitle: string; episodeId: string; episodeTitle: string; episodeNumber: number; positionMs: number; updatedAt: string; }
export interface Settings { bg: 'blur' | 'black'; subs: boolean; subSize: 'm' | 'l' | 'xl'; autoNext: boolean; }
