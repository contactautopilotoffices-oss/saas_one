#pragma once

#include <stdbool.h>
#include "esp_err.h"

/**
 * Fetches and parses GET /api/public/room-display/<roomId>.
 *
 * The payload is shaped by backend/lib/meetingRooms/roomDisplay.ts. Keep this struct and that
 * interface in step; the parser ignores unknown fields, so adding a field server-side is safe.
 */

#define ROOM_MAX_BOOKINGS 12
#define ROOM_STR_SHORT 8   /* "HH:MM" */
#define ROOM_STR_NAME 64
#define ROOM_STR_UUID 40

typedef struct {
    char start[ROOM_STR_SHORT];
    char end[ROOM_STR_SHORT];
    char title[ROOM_STR_NAME];
    int start_min;
    int end_min;
} room_booking_t;

typedef struct {
    /* Identity */
    char room_name[ROOM_STR_NAME];
    char location[ROOM_STR_NAME];
    char property_name[ROOM_STR_NAME];
    int capacity; /* -1 when absent */

    /* Clock, as the server sees it (minutes from midnight IST). */
    int now_min;

    /* State */
    bool busy;

    bool has_current;
    room_booking_t current;
    int current_ends_in_min;

    bool has_next;
    room_booking_t next;
    int next_starts_in_min;

    /* -1 when busy, or when the working day is already over. */
    int free_for_min;

    room_booking_t bookings[ROOM_MAX_BOOKINGS];
    int booking_count;
    /* Bookings the day holds beyond what fitted in the array. */
    int bookings_truncated;

    int poll_after_sec;
} room_state_t;

/**
 * Performs one poll. On ESP_OK `out` is fully populated; on any error `out` is untouched so the
 * caller can keep displaying the last good schedule.
 */
esp_err_t api_client_fetch(const char *base_url, const char *room_id, room_state_t *out);
