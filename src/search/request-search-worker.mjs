import { parentPort, workerData } from "node:worker_threads";
import { Ledger } from "../ledger.mjs";
import { OrganizerStore } from "../organizer-store.mjs";
import { runWithPerson } from "../person-context.mjs";
import { ProfileFacts } from "../profile-facts.mjs";
import { timeZoneFromProfileFacts } from "../temporal-consistency.mjs";
import { createNativeSearchCoordinator } from "./native-search.mjs";
import { searchRequest } from "./request-search.mjs";

const organizer = new OrganizerStore(workerData.databaseTarget);
const store = { requireReady: () => organizer.database };
const ledger = new Ledger(store);
const profileFacts = new ProfileFacts({ store, ledger });
const coordinator = createNativeSearchCoordinator({ store, organizer, ledger });

parentPort.on("message", async ({ personId, query, nowUtc }) => {
  try {
    const result = await runWithPerson(personId, async () => {
      const timeZone = timeZoneFromProfileFacts(profileFacts.list({ status: "active", limit: null }).facts);
      return searchRequest(coordinator, { query, timeZone, nowUtc });
    });
    if (!workerData.traceOnly) {
      parentPort.postMessage(result);
      return;
    }
    const { terms, count, partial, hasMore, scopes, calendarWindow, hits, providers } = result;
    parentPort.postMessage({
      terms, count, partial, hasMore, scopes, calendarWindow,
      providers: providers.map(({ scope, status, count: matches, exhaustive }) => ({
        scope, status, count: matches, exhaustive,
      })),
      candidates: hits.map(({ provider, id, ref, objectType, source, title, matchedFields, actionRef, object }) => ({
        provider, id, ref, objectType, source, title, matchedFields,
        ...(actionRef.occurrence_starts_at_utc ? { occurrenceStartsAtUtc: actionRef.occurrence_starts_at_utc } : {}),
        ...(object?.related?.length ? { related: object.related.map(({ id, ref, type, title }) => ({ id, ref, type, title })) } : {}),
      })),
    });
  } catch {
    parentPort.postMessage({ unavailable: "The request search could not complete." });
  }
});
