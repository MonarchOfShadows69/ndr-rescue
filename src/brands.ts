import { readFileSync } from 'node:fs';
import { z } from 'zod';
import type { Lang } from './types.ts';

const lang = z.enum(['en', 'hinglish', 'hi', 'ta']);
const brandSchema = z.object({
  tone: z.enum(['friendly', 'formal']),
  languages: z.array(lang).min(1),
  /** Opt-out is not listed because no brand may switch it off. */
  allowedActions: z.array(z.enum(['reattempt', 'address', 'prepaid', 'rto'])),
  opsContact: z.string(),
});
export type BrandConfig = z.infer<typeof brandSchema>;

const file = z
  .object({ default: brandSchema })
  .catchall(brandSchema.partial())
  .parse(JSON.parse(readFileSync(new URL('../config/brands.json', import.meta.url), 'utf8')));

export const brandConfig = (brand: string): BrandConfig => ({ ...file.default, ...(brand === 'default' ? {} : file[brand]) });
export const allBrandConfigs = () => file;

/** The language to write in: the customer's if the brand allows it, else the brand's first. */
export const allowedLang = (wanted: Lang, brand: BrandConfig): Lang => (brand.languages.includes(wanted) ? wanted : brand.languages[0]!);
