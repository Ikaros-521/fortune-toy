/**
 * The slice of the official Toy SDK (`window.toy`) that this game calls, written as structural
 * types so neither the core nor the tests need the vendor declaration file. Field names must match
 * the published `toy.d.ts` exactly; `tools/e2e` runs the real script against a fake host to prove
 * the wire format lines up.
 */

export type RankPeriod = 'all' | 'month' | 'week' | 'day';

/** One row of a rank list: no uid, only what is shown. */
export interface RankRow {
  rank: number;
  score: number;
  nickname: string;
  avatar: string;
  /** Shown to everyone; empty unless the caller asked for notes. */
  scoreNote: string;
}

export interface ContainerState {
  deviceType: string;
  viewport: { width: number; height: number };
  orientation: string;
  immersive: boolean;
  /** CSS pixels; `top` already includes the capsule button. */
  safeArea: { top: number; right: number; bottom: number; left: number };
  changedFields: string[];
}

export interface ToySdk {
  isSupport(ability: string): Promise<boolean>;
  getCloudStorage(keys?: string[]): Promise<Record<string, string>>;
  setCloudStorage(items: Record<string, string>): Promise<void>;
  submitScore(req: { board?: number; score: number; scoreNote?: string }): Promise<unknown>;
  getRankList(req?: {
    board?: number;
    period?: RankPeriod;
    limit?: number;
    withScoreNote?: boolean;
  }): Promise<RankRow[]>;
  getRankInfo(req?: {
    board?: number;
    period?: RankPeriod;
    limit?: number;
    withScoreNote?: boolean;
  }): Promise<{
    total: number;
    list: RankRow[];
  }>;
  getMyRank(req?: {
    board?: number;
    period?: RankPeriod;
  }): Promise<{ ranked: boolean; rank: number; score: number }>;
  saveImageToAlbum(req: { base64Data?: string; url?: string; hintMsg?: string }): Promise<unknown>;
  share(req: { path: string }): Promise<void>;
  sharePicture(req: { base64Data?: string; url?: string }): Promise<void>;
  getQrCode(req?: { path?: string; size?: number }): Promise<{ base64: string; url: string }>;
  onContainerChange(listener: (state: ContainerState) => void): () => void;
  getContainerState(): Promise<ContainerState>;
}
