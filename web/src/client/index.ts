// M3.0: طبقة العميل للواجهة الجديدة (الحالة، والطابور، والمزامنة)، متوافقة مع تخزين public/core.js. لا شاشة هنا: الشاشات في M3.1 وما بعده.
export { KEY, OUTBOX_KEY, OutboxFull, defaults, load, save, update, uid } from './store.ts';
export type { State, Op, Auth, Storage } from './store.ts';
export { enqueue, enqueueMany, mine, parked, othersHere, tokenUid, assertCanWrite } from './outbox.ts';
export { ApiError, createApi } from './api.ts';
export { simulating, setSim, onSim } from './sim.ts';
export type { Api, Fetch } from './api.ts';
export { pushAll } from './sync.ts';
export type { PushSummary, OpResult, RejInv } from './sync.ts';
export { applyLogin, applyLogout, storeData, USER_KEY, ROLE } from './login.ts';
export type { LoginResult, StoreChoice } from './login.ts';
export { pullState, syncAll, expire } from './pull.ts';
export { LBL, label, auLabel } from './labels.ts';
export { withQueued, withQueuedAm } from './items.ts';
export type { ItemRow } from './items.ts';
export { pullOps, emptyOps, canReadOps } from './ops.ts';
export type { Ops } from './ops.ts';
export { ENT_KEY, readSaved, saveEntitlement, entOf, effectiveNow, clockNow, offlineStatus, writeVerdict, storeStatus, subscriptionMessage, RO_MSG, FEATURE_MSG, REACCEPT_MSG, OP_FEATURES, OP_FEATURE_MSG, opFeature, hasFeature } from './entitlement.ts';
export type { Ent, Saved, Status, Verdict } from './entitlement.ts';
