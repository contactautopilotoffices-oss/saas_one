#pragma once

#include <stdint.h>

/*
 * Types for the door panel sketch.
 *
 * These live in a header rather than in the .ino on purpose. The Arduino build generates
 * forward prototypes for every function in a .ino and injects them at the top of the file —
 * above any struct defined there. A function like `drawRow(const Row&, int)` then gets a
 * prototype that mentions `Row` before `Row` exists, and the build fails with the unhelpful
 * "'Row' does not name a type". Types reached through an #include are defined first, so the
 * injected prototypes see them.
 */

/* Agenda rows that fit on screen at panel type size. */
#define MAX_ROWS 8

/* How many rows we parse before choosing which ones to show. A busy day can send far more
   than fit, and we must keep the useful end of the list rather than the first eight. */
#define MAX_PARSED_ROWS 24

/* Rooms the picker can list for one property. */
#define MAX_PICKER_ROOMS 12

/** One line of the day: a booking, or a bookable gap. */
struct Row {
    char start[6];
    char end[6];
    char text[48]; /* booked_by, or the "Free, 30 min" label */
    char sub[48];  /* company and/or the booker's note; empty when neither */
    bool isFree;
    uint8_t state; /* 0 done, 1 now, 2 next, 3 upcoming */
};

/** Everything the schedule screen draws for one room. */
struct RoomState {
    char roomName[48];
    char metaLine[64];
    char propertyName[48];

    bool busy;
    bool hasCurrent;
    char curBookedBy[48];
    char curCompany[48]; /* empty when the booking has no company */
    char curComment[64]; /* empty when the booker left no note */
    char curStart[6];
    char curEnd[6];
    int curEndsInMin;
    int curPct;

    bool hasNext;
    char nextBookedBy[48];
    char nextCompany[48];
    char nextStart[6];

    int freeForMin; /* -1 when busy, or when the working day is over */

    char dateLabel[40];
    int nowMin;

    Row rows[MAX_ROWS];
    uint8_t rowCount;
    /* Bookings later today that did not fit on screen. */
    uint8_t moreAfter;
};

/** A room in the property, as offered by the picker and the ROOMS list. */
struct PickerRoom {
    char id[40];
    char name[48];
    char meta[64];
};

/** Which screen the panel is showing. */
enum Screen { SCREEN_PICKER, SCREEN_SCHEDULE };
