/**
 * Canonical sketch buffer helpers.
 */

export interface LiveSketchFileSource {
  id: string;
  name: string;
  content?: string;
}

export interface LiveSketchFile {
  name: string;
  content: string;
}

export const DEFAULT_SKETCH = `void setup() {
  // put your setup code here, to run once:

}

void loop() {
  // put your main code here, to run repeatedly:

}
`;

/**
 * Substitutes the active file's live buffer for its last-saved content; treats
 * missing/non-string content as empty.
 */
export function gatherLiveSketchFiles(
  openFiles: readonly LiveSketchFileSource[],
  activeFileId: string,
  liveCode: string
): LiveSketchFile[] {
  return openFiles.map((file) => ({
    name: file.name,
    content: file.id === activeFileId ? liveCode : typeof file.content === "string" ? file.content : "",
  }));
}
