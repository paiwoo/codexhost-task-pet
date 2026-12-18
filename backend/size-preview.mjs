export function createSizePreview({ readSize, publish, expiry = 15000 }) {
  const sequences = new Map();
  let preview;
  let timer;
  let revision = 0;
  let committedRevision = 0;
  let disposed = false;
  const state = () => ({
    size: preview?.size ?? readSize(),
    committedSize: readSize(),
    revision,
    committedRevision,
  });
  const emit = () => {
    revision++;
    if (!disposed) publish(state());
  };
  const clear = () => {
    clearTimeout(timer);
    timer = undefined;
    preview = undefined;
  };
  const validate = (input) => {
    if (
      !input ||
      typeof input.id !== "string" ||
      !/^[a-zA-Z0-9-]{1,80}$/u.test(input.id) ||
      !Number.isSafeInteger(input.sequence) ||
      input.sequence < 1 ||
      !Number.isSafeInteger(input.committedRevision) ||
      input.committedRevision < 0
    )
      throw new Error("Invalid size preview");
  };
  const claim = (input, requireCurrent = false) => {
    validate(input);
    if (input.sequence <= (sequences.get(input.id) ?? 0)) return false;
    sequences.set(input.id, input.sequence);
    if (sequences.size > 256) sequences.delete(sequences.keys().next().value);
    return !requireCurrent || input.committedRevision === committedRevision;
  };
  return {
    state,
    claim,
    preview(input) {
      if (
        input?.size !== null &&
        (!Number.isInteger(input?.size) || input.size < 120 || input.size > 260)
      )
        throw new Error("Pet size must be between 120 and 260");
      if (disposed || !claim(input)) return state();
      if (input.size === null) {
        if (preview?.id === input.id) {
          clear();
          emit();
        }
      } else if (input.committedRevision === committedRevision) {
        clear();
        preview = { id: input.id, size: input.size };
        timer = setTimeout(() => {
          clear();
          emit();
        }, expiry);
        emit();
      }
      return state();
    },
    committed() {
      clear();
      committedRevision++;
      emit();
    },
    refreshed() {
      clear();
      committedRevision++;
      emit();
    },
    dispose() {
      disposed = true;
      clear();
      sequences.clear();
    },
  };
}
