#pragma once

#include <stdbool.h>
#include "api_client.h"

/**
 * The door-panel screen. Mirrors frontend/components/meeting-rooms/RoomDisplayScreen.tsx at the
 * same 1024x600 coordinates, so the panel and a browser show the same thing.
 *
 * Every function here touches LVGL objects and MUST be called with lvgl_port_lock() held.
 */

/** Builds the screen once, in its "connecting" state. */
void ui_screen_create(void);

/** Repaints from a freshly polled schedule. */
void ui_screen_set_state(const room_state_t *state);

/**
 * Connection indicator. `stale` means several polls in a row have failed, so what is on screen
 * can no longer be trusted as today's schedule.
 */
void ui_screen_set_link(bool online, bool stale);

/** Header clock, ticked locally once a second. */
void ui_screen_set_clock(const char *hhmm, const char *date);
