// The Fresh scope of rules/fresh.catala_en, compiled to fresh.js. Dates are YYYY-MM-DD.
export function fresh(
  published: string,
  filed: string,
  latestFiled: string,
  isBook: boolean,
  arxivYear: number,
  arxivMonth: number,
): { twelve_months: boolean; published_future: boolean; arxiv_month_matches: boolean };
