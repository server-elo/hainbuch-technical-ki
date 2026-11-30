// Pure TypeScript ISO 286 tolerance engine for instant 0-ms client-side FitCalculatorModal
import type { FitSolution } from '../types';

const IT_RANGES = [3, 6, 10, 18, 30, 50, 80, 120, 180, 250, 315, 400, 500];
const IT: Record<number, number[]> = {
  5:  [4, 5, 6, 8, 9, 11, 13, 15, 18, 20, 23, 25, 27],
  6:  [6, 8, 9, 11, 13, 16, 19, 22, 25, 29, 32, 36, 40],
  7:  [10, 12, 15, 18, 21, 25, 30, 35, 40, 46, 52, 57, 63],
  8:  [14, 18, 22, 27, 33, 39, 46, 54, 63, 72, 81, 89, 97],
  9:  [25, 30, 36, 43, 52, 62, 74, 87, 100, 115, 130, 140, 155],
};

const SHAFT_ES: Record<string, number[]> = {
  h: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  g: [-2, -4, -5, -6, -7, -9, -10, -12, -14, -15, -17, -18, -20],
  f: [-6, -10, -13, -16, -20, -25, -30, -36, -43, -50, -56, -62, -68],
  e: [-14, -20, -25, -32, -40, -50, -60, -72, -85, -100, -110, -125, -135],
};

const SHAFT_EI: Record<string, number[]> = {
  k: [0, 1, 1, 1, 2, 2, 2, 3, 3, 4, 4, 4, 5],
  m: [2, 4, 6, 7, 8, 9, 11, 13, 15, 17, 20, 21, 23],
  n: [4, 8, 10, 12, 15, 17, 20, 23, 27, 31, 34, 37, 40],
  p: [6, 12, 15, 18, 22, 26, 32, 37, 43, 50, 56, 62, 68],
};

const BORE_P_ES = [-6, -12, -15, -18, -22, -26, -32, -37, -43, -50, -56, -62, -68];

export const BORE_GRADES = ['H6', 'H7', 'H8', 'H9', 'P7', 'P9'] as const;
export const SHAFT_GRADES = ['e7', 'f7', 'g6', 'h5', 'h6', 'h7', 'js6', 'k6', 'm6', 'n6', 'p6'] as const;

function idxFor(d: number): number {
  for (let i = 0; i < IT_RANGES.length; i++) if (d <= IT_RANGES[i]) return i;
  return -1;
}

export function computeIso286Fit(dNom: number, boreGrade: string, shaftGrade: string): FitSolution | null {
  const i = idxFor(dNom);
  if (i < 0 || !(dNom > 0) || dNom > 500) return null;
  const bDigit = Number(boreGrade.replace(/[^0-9]/g, ''));
  const bLetter = boreGrade.replace(/[0-9]/g, '');
  const sDigit = Number(shaftGrade.replace(/[^0-9]/g, ''));
  const sLetter = shaftGrade.replace(/[0-9]/g, '');
  const itB = IT[bDigit]?.[i];
  const itS = IT[sDigit]?.[i];
  if (!itB || !itS) return null;

  let EI: number;
  let ES: number;
  if (bLetter === 'H') {
    EI = 0;
    ES = itB;
  } else if (bLetter === 'P') {
    ES = BORE_P_ES[i];
    EI = ES - itB;
  } else {
    return null;
  }

  let es: number;
  let ei: number;
  if (sLetter.toLowerCase() === 'js') {
    es = Math.ceil(itS / 2);
    ei = es - itS;
  } else if (SHAFT_ES[sLetter]) {
    es = SHAFT_ES[sLetter][i];
    ei = es - itS;
  } else if (SHAFT_EI[sLetter]) {
    ei = SHAFT_EI[sLetter][i];
    es = ei + itS;
  } else {
    return null;
  }

  const Smax = ES - ei;
  const Smin = EI - es;
  const fitType = Smin >= 0 ? 'Spielpassung' : Smax <= 0 ? 'Presspassung' : 'Übergangspassung';

  return {
    designation: `Ø${dNom} ${boreGrade}/${shaftGrade}`,
    fitType,
    holeGo: +(dNom + ES / 1000).toFixed(4),
    holeGu: +(dNom + EI / 1000).toFixed(4),
    shaftGo: +(dNom + es / 1000).toFixed(4),
    shaftGu: +(dNom + ei / 1000).toFixed(4),
    psh: +(Smax / 1000).toFixed(4),
    puh: +(Smin / 1000).toFixed(4),
  };
}
