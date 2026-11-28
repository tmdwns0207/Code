// 정확도 선택지 (분석 코드 전체를 불러오지 않고도 화면에 보여줄 수 있게 분리)
export type Quality = 'fast' | 'accurate' | 'best';
export const QUALITY_LABEL: Record<Quality, string> = { fast: '빠르게', accurate: '정확하게', best: '최고 (포즈 사용·느림)' };
