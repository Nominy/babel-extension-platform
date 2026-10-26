import type { ErrorDiffAlignment } from './error-diff.mjs';
export const ERROR_TASK_CHANGE_EVENT: string;
export const ERROR_TASK_CANCEL_EVENT: string;
export const ERROR_TASK_STATE_EVENT: string;
export const ERROR_TASK_STATE_ATTRIBUTE: string;
export const ERROR_TASK_NATIVE_REQUEST: string;
export const ERROR_TASK_NATIVE_RESPONSE: string;
export interface ErrorTaskViewIdentity { reviewActionId: string; diffId: string; annotationId: string; trackId: string }
export interface ErrorTaskViewState {
  version: 1; identity: ErrorTaskViewIdentity; phase: string; message: string;
  alignment?: ErrorDiffAlignment;
  receipt?: { provider?: string; model?: string; id?: string; cost?: number };
}
export function sameErrorTaskIdentity(left: unknown, right: unknown): boolean;
export function validErrorDiffAlignment(value: unknown): value is ErrorDiffAlignment;
export function readErrorTaskState(documentRef?: Document): ErrorTaskViewState | null;
export function subscribeErrorTaskState(listener: () => void, documentRef?: Document): () => void;
