import { createStore } from '@/lib/store';

/** True while a review session is on screen: the shell then drops the rail and the top bar (Review board). */
export const reviewSessionActive = createStore(false);
