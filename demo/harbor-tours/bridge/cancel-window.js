// The cancel this site shares with the guesthouse's assistant, through its action bridge.
// bridge-actions.js registers it.
//
// It cancels the trip the visitor booked in the guesthouse's chat with book_departure. The
// reservation code reaches this site as private context (sly_data) from that chat, so no
// agent sees it or passes it on. A cancel is a write, so the runtime runs it in a window on
// this site, where the visitor sees the trip and types the last name on the booking.
import { FareCalculator } from "../js/fare-calculator.js";
import { TripBook } from "../js/trip-book.js";
import { BookingWindow } from "./booking-window.js";
import { SavedTrips } from "./saved-trips.js";

/**
 * Shares a cancel of the trip booked in the calling site's chat. It takes no arguments:
 * the code comes from the chat's private context, and the visitor confirms with their last
 * name in this site's window.
 */
export class CancelWindow {
  /**
   * Describe the shared cancel.
   *
   * :return: The action definition.
   */
  static definition() {
    return {
      name: "cancel_tour_booking",
      description: "Cancel the trip the visitor booked in this chat with book_departure. It takes no arguments: the reservation code reaches this site privately, so never ask for it. A window opens on this site, where the visitor sees the trip and types their last name to cancel it. It returns once the visitor has cancelled or kept the booking there. Returns ok true with the cancelled trips, or ok false with the site's reason, such as the visitor keeping the booking or no trip booked in this chat.",
      effect: "irreversible",
      availability: "bridge",
      callerOrigins: BookingWindow.CALLERS,
      // The form below shows the trip and asks the visitor to cancel it or keep it.
      confirmsInWindow: true,
      // Reads the code the booking wrote. The code stays in the chat after a cancel, so
      // a second cancel finds the booking already cancelled.
      slyData: {
        reads: ["tour_code"],
      },
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {},
      },
      execute: CancelWindow.cancel,
    };
  }

  /**
   * Find the booking from the chat's private code, then ask the visitor in this window.
   *
   * :param args: No arguments.
   * :param context: The bridge's call details, with the caller's origin and sly_data.
   * :return: A refusal now, or a promise of the cancel or the visitor keeping the booking.
   */
  static cancel(args, context) {
    const code = context?.slyData?.tour_code;
    const book = new TripBook();
    SavedTrips.addTo(book);
    const reservation = typeof code === "string" ? SavedTrips.find(book, code) : null;
    if (reservation === null) {
      return {
        ok: false,
        reason: "No tour was booked in this chat, so there is nothing to cancel here. The visitor can cancel on this site's own page with their reservation code and last name.",
      };
    }
    if (reservation.status === "cancelled") {
      return {
        ok: false,
        reason: "This booking is already cancelled.",
      };
    }
    if (!TripBook.lastCancelDay(reservation.trips)) {
      return {
        ok: false,
        reason: TripBook.TOO_LATE_TO_CANCEL,
      };
    }
    const state = {
      book: book,
      reservation: reservation,
      caller: BookingWindow.hostOf(context?.callerOrigin),
      done: false,
    };
    return new Promise(CancelWindow.showForm.bind(null, state));
  }

  /**
   * Show the booking and the last-name form, and wait for the visitor.
   *
   * :param state: The trip book, the reservation, the caller and whether the form is done.
   * :param resolve: Resolves the action with its result.
   */
  static showForm(state, resolve) {
    state.resolve = resolve;
    document.title = "Cancel with Marrow Point Harbor Tours";
    BookingWindow.addStyles();
    document.body.classList.add("booking-window");
    const box = BookingWindow.element("main", "");
    box.append(
      CancelWindow.intro(state),
      CancelWindow.bookingCard(state),
      CancelWindow.form(state, box),
    );
    document.body.append(CancelWindow.header(), box);
    state.form.elements.lastName.focus();
  }

  /**
   * Make the site's header, with its name, so the visitor sees whose window this is.
   *
   * :return: The header element.
   */
  static header() {
    const header = document.createElement("header");
    const brand = BookingWindow.element("span", "Marrow Point ", "brand");
    brand.append(BookingWindow.element("span", "Harbor Tours"));
    header.append(brand, BookingWindow.element("span", "Cancel window", "note"));
    return header;
  }

  /**
   * Say which site asked for this cancel, and that its assistant never saw the code.
   *
   * :param state: The cancel state, with the caller's host.
   * :return: The intro section.
   */
  static intro(state) {
    const intro = BookingWindow.element("section", "", "intro");
    intro.append(
      BookingWindow.element("p", "Cancelling from another site's chat", "eyebrow"),
      BookingWindow.element("h1", "Cancel your trip"),
      BookingWindow.element("p", `The assistant on ${state.caller} asked us to cancel the trip you booked in its chat. It never saw your reservation code: the code came from that chat privately. Type the last name on the booking to cancel it.`, "note"),
    );
    return intro;
  }

  /**
   * Show the booking: its code, trips, party and total, and the free-cancel day.
   *
   * :param state: The cancel state, with the reservation.
   * :return: The booking card.
   */
  static bookingCard(state) {
    const card = BookingWindow.element("section", "", "panel");
    card.setAttribute("aria-label", "Your booking");
    const pairs = [["Reservation", state.reservation.code]];
    for (const trip of state.reservation.trips) {
      pairs.push(["Trip", TripBook.label(trip)]);
      pairs.push(["Party", FareCalculator.partyText(trip)]);
    }
    pairs.push(["Total", FareCalculator.money(state.reservation.total)]);
    card.append(
      BookingWindow.element("h2", "Your booking"),
      BookingWindow.summary(pairs),
      BookingWindow.element("p", "Cancelling is free online until the end of the day before your trip. There is nothing to pay.", "note"),
    );
    return card;
  }

  /**
   * Make the form: the last name, with Cancel this booking and Keep my booking.
   *
   * :param state: The cancel state. The form and its error line are stored on it.
   * :param box: The window's content, replaced once the visitor cancels or keeps it.
   * :return: The form.
   */
  static form(state, box) {
    const form = BookingWindow.element("form", "", "panel");
    form.noValidate = true;
    state.form = form;
    const label = BookingWindow.element("label", "Last name on the booking");
    label.htmlFor = "cancel-lastName";
    const input = document.createElement("input");
    input.id = "cancel-lastName";
    input.name = "lastName";
    input.type = "text";
    input.autocomplete = "family-name";
    input.maxLength = 60;
    input.required = true;
    state.error = BookingWindow.message("lastName");
    state.error.setAttribute("role", "alert");
    input.setAttribute("aria-describedby", state.error.id);
    const cancelButton = BookingWindow.element("button", "Cancel this booking");
    cancelButton.type = "submit";
    const keepButton = BookingWindow.element("button", "Keep my booking", "secondary");
    keepButton.type = "button";
    const actions = BookingWindow.element("div", "", "actions");
    actions.append(cancelButton, keepButton);
    form.append(label, input, state.error, actions);
    form.addEventListener("submit", CancelWindow.submit.bind(null, state, box));
    keepButton.addEventListener("click", CancelWindow.keep.bind(null, state, box));
    return form;
  }

  /**
   * Cancel with the trip book's rules when the last name matches.
   *
   * :param state: The cancel state, with the form, the trip book and the resolver.
   * :param box: The window's content, replaced once the trip is cancelled.
   * :param event: The submit event.
   */
  static submit(state, box, event) {
    event.preventDefault();
    if (state.done) {
      return;
    }
    const lastName = state.form.elements.lastName.value;
    const result = state.book.cancel(state.reservation.code, lastName);
    if (result.errors) {
      // The visitor cannot change the code here, so every refusal shows under the name.
      state.error.textContent = result.errors.lastName || "That last name is not the one on this booking.";
      state.error.hidden = false;
      state.form.elements.lastName.setAttribute("aria-invalid", "true");
      state.form.elements.lastName.focus();
      return;
    }
    SavedTrips.save(result.reservation);
    state.done = true;
    const notice = BookingWindow.element("section", "", "confirmation");
    notice.append(
      BookingWindow.element("h2", "Cancelled"),
      BookingWindow.element("p", `Reservation ${result.reservation.code} is cancelled. There is nothing to pay. This window closes now.`),
    );
    box.replaceChildren(notice);
    state.resolve(CancelWindow.describe(result.reservation));
  }

  /**
   * End the action without cancelling, after the visitor clicks Keep my booking.
   *
   * :param state: The resolver, the caller's host and whether the form is done.
   * :param box: The window's content.
   */
  static keep(state, box) {
    if (state.done) {
      return;
    }
    state.done = true;
    const notice = BookingWindow.element("section", "", "panel");
    notice.append(
      BookingWindow.element("h2", "Kept"),
      BookingWindow.element("p", `Your booking stands. This window closes now, and the chat on ${state.caller} carries on.`),
    );
    box.replaceChildren(notice);
    state.resolve({
      ok: false,
      reason: "The visitor kept the booking in the cancel window. Nothing was cancelled.",
    });
  }

  /**
   * Describe the cancelled reservation for the calling assistant, without the code or the
   * visitor's details.
   *
   * :param reservation: The cancelled reservation.
   * :return: The status, trips and a note.
   */
  static describe(reservation) {
    const trips = [];
    for (const trip of reservation.trips) {
      trips.push({
        trip: TripBook.label(trip),
        party: FareCalculator.partyText(trip),
      });
    }
    return {
      ok: true,
      status: reservation.status,
      trips: trips,
      note: "Cancelled in this site's window. There is nothing to pay.",
    };
  }
}
