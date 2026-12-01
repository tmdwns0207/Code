// 곡(프로젝트) 데이터. 영상은 유튜브 링크나 이 기기·팀 서버의 영상 파일.

export interface VideoMeta {
  url?: string;
  /** 유튜브 링크로 연 영상의 ID — 영상 파일 없이 유튜브 플레이어로 재생 */
  youtubeId?: string;
  /** 사이트에 올린 영상 파일 (사이트 기준 경로, 예: library/videos/a.mp4) */
  file?: string;
  width: number;
  height: number;
  duration: number;
}

export interface ProjectInfo {
  id: string;
  title: string;
  video: VideoMeta;
}

/**
 * 곡 안의 구간 (인트로·1절·후렴 …). 시작 순으로 정렬.
 * end가 없으면 다음 구간 시작(마지막이면 곡 끝)까지.
 */
export interface Section {
  name: string;
  start: number;
  end?: number;
}

/** 팀·공유 코드로 나누는 곡 내용 */
export interface Song {
  project: ProjectInfo;
  sections: Section[];
}

/** 기기에 저장하는 곡 레코드 (IndexedDB) */
export interface ProjectRecord {
  id: string;
  song: Song;
  /** 영상 Blob이 IndexedDB에 저장되어 있는지 */
  hasVideo: boolean;
  updatedAt: number;
  /** 마지막 연습 상태 (이어보기) */
  playback?: PlaybackState;
  /** 목록에 보여줄 작은 장면 (JPEG data URL 또는 유튜브 썸네일 주소) */
  thumb?: string;
  lastOpenedAt?: number;
  /** 팀 서버에 올린 곡이면 연결 정보 (version = 마지막으로 맞춘 서버 버전) */
  remote?: { url: string; id: string; version: number };
  /** 팀에 올리기로 했지만 아직 못 올림 */
  shareToTeam?: boolean;
  /** 사이트 목록(관리자가 올린 곡)에서 온 곡: 목록의 곡 번호와 마지막으로 맞춘 내용 */
  site?: { id: string; rev: string };
}

export interface PlaybackState {
  t: number;
  rate: number;
  mirror: boolean;
  loop: { a: number; b: number } | null;
  loopOn: boolean;
}

/** 세트리스트: 공연 순서대로 이어서 연습할 곡 묶음 */
export interface Setlist {
  id: string;
  title: string;
  /** 곡(프로젝트) ID, 공연 순서 */
  items: string[];
  /** 곡 사이 쉬는 시간(초). 0이면 바로 다음 곡 */
  gap: number;
  updatedAt: number;
  /** 사이트 목록에서 온 세트리스트 */
  site?: boolean;
}
