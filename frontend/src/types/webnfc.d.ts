/**
 * The part of Web NFC the app uses (https://w3c.github.io/web-nfc/). TypeScript's DOM library
 * does not include it, and it exists only in some browsers (Chrome on Android). Only writing a
 * URL record is declared.
 */

interface NDEFRecordInit {
  recordType: string;
  data?: string;
}

interface NDEFMessageInit {
  records: NDEFRecordInit[];
}

interface NDEFWriteOptions {
  overwrite?: boolean;
  signal?: AbortSignal;
}

declare class NDEFReader {
  constructor();
  write(message: string | NDEFMessageInit, options?: NDEFWriteOptions): Promise<void>;
}
