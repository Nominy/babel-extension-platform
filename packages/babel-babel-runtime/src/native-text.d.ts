/**
 * Segment text as Babel delivers it: a string, a JSON number for a digit-only
 * text (content `11` is the text "11"), or null/absent for no text.
 */
export type BabelNativeText = string | number | null | undefined;
/** Whether `value` is segment text Babel can deliver (string, finite number, null or absent). */
export declare function isNativeText(value: unknown): value is BabelNativeText;
/**
 * The one reader for annotation content and pending text: strings as is,
 * finite numbers as their decimal text ("11"), anything else as ''.
 */
export declare function nativeText(value: unknown): string;
