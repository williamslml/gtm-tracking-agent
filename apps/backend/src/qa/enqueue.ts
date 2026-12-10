/** Encola el QA de un item: Inngest en la web, cola local en escritorio. */
import { desktopJobs } from '../jobs/desktop-jobs.js';
import { isDesktopAuthEnabled } from '../lib/desktop-auth.js';
import { inngest } from './inngest-functions.js';
import type { QaItemRequestedEventData } from './qa-job.js';

export async function enqueueQaItem(data: QaItemRequestedEventData): Promise<void> {
  if (isDesktopAuthEnabled()) {
    await desktopJobs().enqueue(data);
    return;
  }
  await inngest.send({ name: 'qa/item.requested', data });
}
