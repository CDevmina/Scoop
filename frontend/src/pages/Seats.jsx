import { useEffect, useState, useMemo, useRef } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { FaMapMarkerAlt, FaCalendarAlt, FaClock } from "react-icons/fa";
import { AnimatePresence, motion } from "motion/react";
import { getShowtimeDetails } from "../utils/apiService";
import SeatMap, { SeatLegend } from "../components/SeatMap";
import TicketSelection from "../components/TicketSelection";
import ActionButtons from "../components/ActionButtons";
import LoadingScreen from "../components/LoadingScreen";
import { getSocketIO } from "../utils/socketUtil";
import {
  createSession,
  fetchSession,
  updateSession,
  releaseSession,
  getHoldTag,
} from "../utils/sessionService";

const MAX_SEATS = 6;

// Leaving the page gives the seats back. React's dev mode unmounts and
// remounts every component once on purpose, so the release waits a tick and
// is called off if the page comes straight back.
let pendingRelease = null;

// One load per showing at a time, so a double mount can't open two holds.
const loads = new Map();
const loadHold = (showtimeId) => {
  if (!loads.has(showtimeId)) {
    const run = (async () => {
      try {
        const existing = await fetchSession();
        if (existing.showtimeId === showtimeId) return existing;
        await releaseSession();
      } catch {
        // No hold, or it ran out: start a fresh one
      }
      return createSession({ showtimeId, selectedSeats: [], adultTickets: 0, childTickets: 0 });
    })();
    loads.set(showtimeId, run);
    run.finally(() => loads.delete(showtimeId));
  }
  return loads.get(showtimeId);
};

const SeatsPage = () => {
  const [selectedSeats, setSelectedSeats] = useState([]);
  const [adultTickets, setAdultTickets] = useState(0);
  const [childTickets, setChildTickets] = useState(0);
  const [showtimeDetails, setShowtimeDetails] = useState(null);
  // seat -> when someone else's hold on it runs out
  const [lockedSeats, setLockedSeats] = useState({});
  const [expiresAt, setExpiresAt] = useState(null);
  const [now, setNow] = useState(Date.now());
  const [holdError, setHoldError] = useState(null);
  const [ready, setReady] = useState(false);
  const continuing = useRef(false);
  const navigate = useNavigate();
  const location = useLocation();
  const socket = getSocketIO();

  const queryParams = new URLSearchParams(location.search);
  const showtimeId = queryParams.get("showtimeId");

  const rows = 10;
  const cols = 23;

  const seats = useMemo(
    () =>
      Array.from({ length: rows }, (_, rowIndex) =>
        Array.from({ length: cols }, (_, colIndex) => {
          if (colIndex === 5 || colIndex === 11 || colIndex === 17) {
            return null;
          }
          return `${String.fromCharCode(65 + rowIndex)}${colIndex + 1}`;
        })
      ),
    [rows, cols]
  );

  useEffect(() => {
    const fetchShowtimeDetails = async () => {
      try {
        const details = await getShowtimeDetails(showtimeId);
        setShowtimeDetails(details);
        // Seats other people are already holding
        setLockedSeats((prev) => {
          const next = { ...prev };
          for (const { seat, expiresAt: until } of details.heldSeats || []) next[seat] = until;
          return next;
        });
      } catch (error) {
        console.error("Failed to fetch showtime details:", error);
      }
    };

    if (showtimeId) {
      fetchShowtimeDetails();
    }
  }, [showtimeId]);

  const applyHold = (hold) => {
    setSelectedSeats(hold.selectedSeats);
    setAdultTickets(hold.adultTickets);
    setChildTickets(hold.childTickets);
    setExpiresAt(hold.expiresAt);
  };

  useEffect(() => {
    if (!showtimeId) return;
    let cancelled = false;
    loadHold(showtimeId)
      .then((hold) => {
        if (cancelled) return;
        applyHold(hold);
        setReady(true);
      })
      .catch((error) => {
        if (!cancelled) setHoldError(error.message);
      });
    return () => {
      cancelled = true;
    };
  }, [showtimeId]);

  // Send seat changes to the server. If it says no (someone else got the
  // seat, or a limit was hit), show why and go back to what the server has.
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    updateSession({ showtimeId, selectedSeats, adultTickets, childTickets })
      .then(() => {
        if (!cancelled) setHoldError(null);
      })
      .catch(async (error) => {
        if (cancelled) return;
        setHoldError(error.message);
        try {
          applyHold(await fetchSession());
        } catch {
          // The hold is gone; the timer below sends the visitor home
          setExpiresAt(Date.now());
        }
      });
    return () => {
      cancelled = true;
    };
  }, [ready, showtimeId, selectedSeats, adultTickets, childTickets]);

  // One clock for the countdown and for clearing other people's expired holds
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const timeLeft = expiresAt ? Math.max(0, Math.round((expiresAt - now) / 1000)) : null;

  useEffect(() => {
    if (timeLeft !== 0) return;
    releaseSession();
    alert("Your seat hold ran out, so the seats went back on sale. Redirecting to home page.");
    navigate("/");
  }, [timeLeft, navigate]);

  // Closing or reloading the tab gives the seats back
  useEffect(() => {
    const handleBeforeUnload = (event) => {
      event.preventDefault();
      event.returnValue =
        "Are you sure you want to leave? This will cancel the booking session.";
    };
    const handlePageHide = () => releaseSession({ keepalive: true });

    window.addEventListener("beforeunload", handleBeforeUnload);
    window.addEventListener("pagehide", handlePageHide);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, []);

  // Going anywhere but checkout gives the seats back
  useEffect(() => {
    clearTimeout(pendingRelease);
    return () => {
      if (!continuing.current) {
        pendingRelease = setTimeout(() => releaseSession(), 0);
      }
    };
  }, []);

  const [limitHit, setLimitHit] = useState(false);

  const handleSeatClick = (seat) => {
    if (showtimeDetails?.bookedSeats.includes(seat)) return;

    if (selectedSeats.includes(seat)) {
      setSelectedSeats(selectedSeats.filter((s) => s !== seat));
      // Take the seat off whichever ticket type still has one
      if (adultTickets > 0) setAdultTickets(adultTickets - 1);
      else setChildTickets(Math.max(childTickets - 1, 0));
      setLimitHit(false);
    } else if (selectedSeats.length < MAX_SEATS) {
      setSelectedSeats([...selectedSeats, seat]);
      setAdultTickets(adultTickets + 1);
    } else {
      setLimitHit(true);
    }
  };

  useEffect(() => {
    // Join the showtime room
    socket.emit("join-showtime", showtimeId);

    // Seats other people pick. Our own holds are skipped by their tag.
    socket.on("seats-locked", ({ seats, holdTag, expiresAt: until }) => {
      if (holdTag === getHoldTag()) return;
      setLockedSeats((prev) => {
        const next = { ...prev };
        for (const seat of seats) next[seat] = until || Date.now() + 5 * 60 * 1000;
        return next;
      });
    });

    socket.on("seats-unlocked", ({ seats, holdTag }) => {
      if (holdTag === getHoldTag()) return;
      setLockedSeats((prev) => {
        const next = { ...prev };
        for (const seat of seats) delete next[seat];
        return next;
      });
    });

    // Listen for seats booked events
    socket.on("seats-booked", ({ seats }) => {
      setShowtimeDetails((prevDetails) => prevDetails && ({
        ...prevDetails,
        bookedSeats: [...prevDetails.bookedSeats, ...seats],
      }));
    });

    // Cleanup on component unmount
    return () => {
      socket.emit("leave-showtime", showtimeId);
      socket.off("seats-locked");
      socket.off("seats-unlocked");
      socket.off("seats-booked");
    };
  }, [socket, showtimeId]);

  // Holds by others that have run out drop off the map without waiting for
  // an event, and our own seats are never shown as someone else's.
  const locked = Object.keys(lockedSeats).filter(
    (seat) => lockedSeats[seat] > now && !selectedSeats.includes(seat)
  );

  if (!showtimeDetails) {
    return <LoadingScreen />;
  }

  const minutes = timeLeft === null ? "-" : Math.floor(timeLeft / 60);
  const seconds = timeLeft === null ? "--" : ("0" + (timeLeft % 60)).slice(-2);
  const lowTime = timeLeft !== null && timeLeft < 60;

  return (
    <div className="mx-auto max-w-7xl px-4 pb-10 md:px-8">
      <div className="flex flex-col gap-6 border-b border-velvet-700 pb-6 md:flex-row md:items-end md:justify-between">
        <div>
          <p className="text-sm font-semibold text-amber-400">Pick your seats</p>
          <h1 className="mt-1 font-heading text-5xl font-black uppercase leading-none md:text-7xl">
            {showtimeDetails.movieTitle}
          </h1>
          <p className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm text-paper/70">
            <span className="inline-flex items-center gap-2">
              <FaMapMarkerAlt className="text-paper/40" />
              {showtimeDetails.cinemaLocation}
            </span>
            <span className="inline-flex items-center gap-2">
              <FaCalendarAlt className="text-paper/40" />
              {showtimeDetails.date}
            </span>
            <span className="inline-flex items-center gap-2">
              <FaClock className="text-paper/40" />
              {showtimeDetails.time}, {showtimeDetails.theatreType}
            </span>
          </p>
        </div>
        <div
          className={`flex items-center gap-3 rounded-2xl border px-4 py-3 ${
            lowTime ? "border-rose-500/60 text-rose-400" : "border-velvet-600"
          }`}
          role="timer"
          aria-label="Time left to finish booking"
        >
          <span className="text-xs text-paper/60">Seats held for</span>
          <span className="font-heading text-3xl font-black tabular-nums">
            {minutes}:{seconds}
          </span>
        </div>
      </div>

      <div className="mt-10 grid gap-10 lg:grid-cols-[1fr_320px]">
        <div className="min-w-0 space-y-6">
          <SeatMap
            seats={seats}
            selected={selectedSeats}
            locked={locked}
            booked={showtimeDetails.bookedSeats}
            onToggle={handleSeatClick}
          />
          <SeatLegend />
        </div>

        <aside className="h-max rounded-3xl border border-velvet-700 bg-velvet-800/60 p-6 lg:sticky lg:top-28">
          <p className="text-sm font-semibold">Your seats</p>
          <ul className="mt-3 flex min-h-[2.25rem] flex-wrap gap-2" aria-live="polite">
            {selectedSeats.length === 0 && (
              <li className="text-sm text-paper/50">
                Tap a seat on the map. You can take up to six, and they&apos;re
                yours until the timer runs out.
              </li>
            )}
            <AnimatePresence initial={false}>
              {selectedSeats.map((s) => (
                <motion.li
                  key={s}
                  layout
                  initial={{ opacity: 0, scale: 0.6 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.6 }}
                >
                  <button
                    onClick={() => handleSeatClick(s)}
                    className="rounded-full bg-amber-400 px-3 py-1 text-sm font-bold text-velvet-900"
                    aria-label={`Remove seat ${s}`}
                  >
                    {s} ×
                  </button>
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
          {limitHit && (
            <p className="mt-2 text-sm text-rose-400">
              Six seats is the most one booking can hold.
            </p>
          )}
          {holdError && (
            <p className="mt-2 text-sm text-rose-400" role="alert">
              {holdError}
            </p>
          )}

          <TicketSelection
            selectedSeats={selectedSeats}
            adultTickets={adultTickets}
            setAdultTickets={setAdultTickets}
            childTickets={childTickets}
            setChildTickets={setChildTickets}
            ADULT_PRICE={showtimeDetails.adultTicketPrice}
            CHILD_PRICE={showtimeDetails.kidTicketPrice}
          />

          <ActionButtons
            selectedSeats={selectedSeats}
            disabled={!ready || selectedSeats.length !== adultTickets + childTickets}
            onContinue={() => {
              continuing.current = true;
            }}
            onBack={() => {
              releaseSession();
              navigate(-1);
            }}
          />
        </aside>
      </div>
    </div>
  );
};

export default SeatsPage;
