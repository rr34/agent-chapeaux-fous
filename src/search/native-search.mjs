import { SearchCoordinator } from "./search-coordinator.mjs";
import { CalendarSearchProvider } from "./providers/calendar-search-provider.mjs";
import { ContactSearchProvider } from "./providers/contact-search-provider.mjs";
import { HistorySearchProvider } from "./providers/history-search-provider.mjs";
import { FileSearchProvider } from "./providers/file-search-provider.mjs";
import { EmailSearchProvider } from "./providers/email-search-provider.mjs";
import { NativeObjectDomainSearchProvider } from "./providers/native-object-domain-search-provider.mjs";
import { TranscriptSearchProvider } from "./providers/transcript-search-provider.mjs";
import { nativeFirstClassObjectTypes } from "../native-object-types.mjs";

export const nativeObjectSearchDomains = Object.freeze([
  ["todos", "Native to-do groups and personal tasks.", ["todos.todo_group", "todos.personal_task"]],
  ["things", "Native physical-item groups and possessions.", ["things.physical_item_group", "things.physical_item"]],
  ["journal", "Native journal groups, trackers, and entries.", ["journal.group", "journal.tracker", "journal.entry"]],
  ["content", "Native content-library groups, items, and tags.", ["video.content_group", "video.content_item", "video.content_tag"]],
  ["video", "Native source-grounded video scripts.", ["video.script"]],
  ["profile", "Native durable profile facts and preferences.", ["profile.fact"]],
  ["correspondence", "Synchronized correspondence items.", ["correspondence.item"]],
]);

export const nativeGlobalSearchObjectTypes = Object.freeze([
  "calendar.event", "calendar.routine",
  "contacts.contact", "contacts.method",
  "files.file",
  ...nativeObjectSearchDomains.flatMap(([, , domainTypes]) => domainTypes),
]);

const localFirstClassObjectTypes = nativeFirstClassObjectTypes
  .filter(({ table }) => table)
  .map(({ id }) => id);
const missingGlobalSearchOwner = localFirstClassObjectTypes
  .find((id) => !nativeGlobalSearchObjectTypes.includes(id));
if (missingGlobalSearchOwner) {
  throw new Error(`Local first-class object type ${missingGlobalSearchOwner} has no global search provider owner`);
}

export function createNativeSearchCoordinator({ store, organizer, ledger, libraryPassageSearch }) {
  return new SearchCoordinator({ providers: [
    new CalendarSearchProvider({ store, organizer }),
    new ContactSearchProvider({ organizer }),
    new FileSearchProvider({ ledger, organizer }),
    new HistorySearchProvider({ ledger }),
    ...nativeObjectSearchDomains.map(([id, description, domainTypes]) => new NativeObjectDomainSearchProvider({
      id, description, organizer, domainTypes,
    })),
    ...(libraryPassageSearch ? [new TranscriptSearchProvider(libraryPassageSearch)] : []),
    new NativeObjectDomainSearchProvider({
      id: "objects",
      description: "Searchable first-class native objects.",
      organizer,
      global: false,
    }),
  ] });
}

export function registerEmailSearchProvider(searchCoordinator, client, options = {}) {
  searchCoordinator.register(new EmailSearchProvider({ client, ...options }));
  return searchCoordinator;
}
