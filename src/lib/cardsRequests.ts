// Cards list requests are replaceable: an add/retry/deck change must win
// over an earlier append, while repeated "See more" taps must not overlap.
export function createCardsRequestGate() {
  type Ticket = { controller: AbortController; timer: ReturnType<typeof setTimeout> };
  let active: Ticket | null = null;
  const cancel = () => {
    if (!active) return;
    const old = active;
    active = null;
    clearTimeout(old.timer);
    old.controller.abort();
  };
  return {
    begin(append: boolean, deadlineMs = 12000): Ticket | null {
      if (append && active) return null;
      cancel();
      const controller = new AbortController();
      const ticket = {
        controller,
        timer: setTimeout(() => controller.abort(), deadlineMs),
      };
      active = ticket;
      return ticket;
    },
    isCurrent(ticket: Ticket): boolean {
      return active === ticket;
    },
    finish(ticket: Ticket): boolean {
      if (active !== ticket) return false;
      clearTimeout(ticket.timer);
      active = null;
      return true;
    },
    cancel,
  };
}

// A changing deck or sparse result can contain an overlap at an offset boundary.
// Keep the latest already-rendered row and add distinct IDs only.
export function appendUniqueCards<T extends { id: string }>(previous: T[], batch: T[]): T[] {
  const seen = new Set(previous.map(card => card.id));
  return [...previous, ...batch.filter(card => {
    if (seen.has(card.id)) return false;
    seen.add(card.id);
    return true;
  })];
}
