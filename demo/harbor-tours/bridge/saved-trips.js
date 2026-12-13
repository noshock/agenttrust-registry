// The reservations made in this site's booking windows, kept so that a later window can
// cancel one. booking-window.js saves them and cancel-window.js reads them.

/**
 * Keeps the reservations made in this site's bridge windows in localStorage, on this
 * site's own origin, so a cancel window can find a booking an earlier window made.
 *
 * Each window starts a fresh trip book, so without this a booking would live only in the
 * window that made it. A real site would keep its reservations on its own server.
 */
export class SavedTrips {
  /**
   * The localStorage item that holds the saved reservations, as a JSON list.
   */
  static KEY = "marrow-point-tours-bridge-reservations-v1";

  /**
   * Read the saved reservations.
   *
   * :return: The reservations, or an empty list when none are saved or storage is blocked.
   */
  static all() {
    try {
      const list = JSON.parse(localStorage.getItem(SavedTrips.KEY) || "[]");
      return Array.isArray(list) ? list : [];
    } catch (error) {
      return [];
    }
  }

  /**
   * Save a reservation, replacing an earlier copy with the same code.
   *
   * :param reservation: The reservation, as the trip book keeps it.
   */
  static save(reservation) {
    const kept = [];
    for (const saved of SavedTrips.all()) {
      if (saved.code !== reservation.code) {
        kept.push(saved);
      }
    }
    kept.push(reservation);
    try {
      localStorage.setItem(SavedTrips.KEY, JSON.stringify(kept));
    } catch (error) {
      // Storage is blocked: the booking stands, but a later window cannot find it.
    }
  }

  /**
   * Add the saved reservations to a trip book, so its look-ups, cancels and free places
   * count them.
   *
   * :param book: A trip book.
   */
  static addTo(book) {
    for (const saved of SavedTrips.all()) {
      let known = false;
      for (const reservation of book.reservations) {
        if (reservation.code === saved.code) {
          known = true;
        }
      }
      if (!known) {
        book.reservations.push(saved);
      }
    }
  }

  /**
   * Find a reservation in a trip book by its code alone.
   *
   * :param book: A trip book.
   * :param code: The reservation code.
   * :return: The reservation, or null.
   */
  static find(book, code) {
    for (const reservation of book.reservations) {
      if (reservation.code === code) {
        return reservation;
      }
    }
    return null;
  }
}
