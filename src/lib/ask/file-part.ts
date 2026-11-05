// Kept apart from files.ts so the store can use it without loading the file helpers.

/** The data part a message's attached files ride on (D-218). */
export const FILES_PART = "data-files";

/** Files on one message; the composer holds the same number (D-218). */
export const FILES_PER_MESSAGE = 5;

/** The acts that place a file the person attached (D-218), offered once a message in the conversation carries one. */
export const FILE_ACTS: readonly string[] = ["library_add_document", "library_add_proposal", "library_add_approved_proposal", "package_add_files", "library_upload_copy", "rfp_upload_edited_copy", "intake_import_emails", "person_add_file", "exhibit_add_from_ask_file", "exhibit_new_version_from_ask_file", "sme_file_add"];
