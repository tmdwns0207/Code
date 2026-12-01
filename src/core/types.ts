// 설계서 "데이터 모델"을 그대로 따른다. 영상 하나당 분석 JSON 하나.
// 설계서에 없는 확장 필드는 주석에 (확장)으로 표시한다.

export interface VideoMeta {
  url?: string;
  /** (확장) 유튜브 링크로 연 영상의 ID — 영상 파일 없이 유튜브 플레이어로 재생 */
  youtubeId?: string;
  fps: number;
  width: number;
  height: number;
  duration: number;
}

export interface ProjectInfo {
  id: string;
  title: string;
  teamId?: string;
  video: VideoMeta;
}

export interface Member {
  trackId: number;
  name: string;
  color: string;
  assignedUser?: string;
  /** (확장) "멤버 아님"으로 제외한 트랙 */
  hidden?: boolean;
}

/** [시간, x, y, w, h, 신뢰도] */
export type TrackSample = [number, number, number, number, number, number];

export interface Tracks {
  sampleRate: number;
  data: Record<string, TrackSample[]>;
}

export type PartType = 'all' | 'solo' | 'center' | 'unit';

export interface Part {
  start: number;
  end: number;
  trackIds: number[];
  type: PartType;
  source: 'auto' | 'manual';
  /** (확장) "인트로", "후렴 1" 같은 구간 이름 */
  label?: string;
}

export interface Beats {
  bpm: number;
  times: number[];
  countOneAt: number;
}

export interface Stage {
  /** 무대 바닥 네 꼭짓점: 앞-왼, 앞-오, 뒤-오, 뒤-왼 (영상 픽셀 좌표) */
  corners: [number, number][];
}

export interface Loop {
  name: string;
  start: number;
  end: number;
}

export interface IdFix {
  at: number;
  swap: [number, number];
}

/** (확장) 짧게 잡힌 ID를 다른 멤버에 합친 기록. 원본 추적은 그대로 둔다. */
export interface Merge {
  from: number;
  into: number;
}

export interface Analysis {
  project: ProjectInfo;
  members: Member[];
  tracks: Tracks;
  parts: Part[];
  beats?: Beats;
  stage?: Stage;
  loops: Loop[];
  idFixes: IdFix[];
  merges: Merge[];
  /** (확장) 사용자가 알려준 멤버 수. 이보다 많이 잡힌 ID는 합칠 후보로 보여준다 */
  expectedMembers?: number;
  /** (확장) 이미 반영한 팀 서버 자동 분석 결과 번호 — 팀원 모두가 공유해 같은 결과를 두 번 반영하지 않게 */
  serverResultId?: string;
}

/** 기기에 저장하는 프로젝트 레코드 (IndexedDB) */
export interface ProjectRecord {
  id: string;
  analysis: Analysis;
  isDemo: boolean;
  /** 영상 Blob이 IndexedDB에 저장되어 있는지 */
  hasVideo: boolean;
  /** 이 기기 사용자의 "내 파트" 멤버 */
  myTrackId?: number;
  /** 사용자가 "아니요"로 넘긴 ID 교환 제안 (시간·멤버 키) */
  dismissedSwaps: string[];
  /** "누가 누구?"에서 확인을 마친 순간 */
  checkedMoments?: string[];
  /** 분석 데이터가 있는지(영상만 연 경우 false) */
  analyzed: boolean;
  updatedAt: number;
  /** 마지막 연습 상태 (이어보기) */
  playback?: PlaybackState;
  /** 목록에 보여줄 작은 장면 (JPEG data URL) */
  thumb?: string;
  lastOpenedAt?: number;
  /** 팀 서버에 올린 프로젝트면 연결 정보 (version = 마지막으로 맞춘 서버 버전) */
  remote?: { url: string; id: string; version: number };
  /** 반영한 서버 자동 분석 결과 번호 */
  appliedResultId?: string;
  /** (확장) 직접 확대: 이 기기 사용자가 정한 확대 지점 [시간, x, y, w, h] (영상 픽셀) */
  zoom?: [number, number, number, number, number][];
  /** 직접 확대 켜짐 (지점이 있을 때. 없으면 켬으로 본다) */
  zoomOn?: boolean;
  /** 팀에 올리기로 했지만 아직 못 올림 */
  shareToTeam?: boolean;
}

export interface PlaybackState {
  t: number;
  rate: number;
  mirror: boolean;
  selected: number | null;
  loop: { a: number; b: number } | null;
  loopOn: boolean;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
  conf: number;
}

/** (확장) 세트리스트: 공연 순서대로 이어서 연습할 곡 묶음 */
export interface Setlist {
  id: string;
  title: string;
  /** 곡(프로젝트) ID, 공연 순서 */
  items: string[];
  /** 곡 사이 쉬는 시간(초). 0이면 바로 다음 곡 */
  gap: number;
  updatedAt: number;
}
