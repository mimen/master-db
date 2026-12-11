// Thin entry module so Metro emits an explicit async chunk path for UnknownSenderBanner
// instead of pulling contacts-add-panel into __common via a pathless import from entry.
export { UnknownSenderBanner } from "./contacts-add-panel";
