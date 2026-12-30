/** What a trial of a linked box's app is known by, in its frame ticket and in
 *  @mantle/content app-trial.ts. Never a uuid alone, so no other app frame
 *  takes the ticket, nor does this one take another's. */
export const sharedAppKey = (peer: string, id: string) => `trial.${peer}.${id}`.toLowerCase();
