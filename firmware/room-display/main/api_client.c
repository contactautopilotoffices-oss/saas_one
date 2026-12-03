#include "api_client.h"
#include "app_config.h"

#include <string.h>
#include <stdlib.h>

#include "esp_log.h"
#include "esp_http_client.h"
#include "esp_crt_bundle.h"
#include "cJSON.h"

static const char *TAG = "api";

/* ---------------------------------------------------------------- accumulate */

typedef struct {
    char *buf;
    int len;
    int cap;
    bool overflow;
} rx_buf_t;

static esp_err_t http_event(esp_http_client_event_t *evt)
{
    rx_buf_t *rx = (rx_buf_t *)evt->user_data;

    if (evt->event_id != HTTP_EVENT_ON_DATA || rx == NULL) {
        return ESP_OK;
    }

    /*
     * Drop the tail rather than grow without bound: a wall panel must not be talked into
     * exhausting its heap by whatever answers on that URL.
     */
    if (rx->len + evt->data_len >= rx->cap) {
        rx->overflow = true;
        return ESP_OK;
    }

    memcpy(rx->buf + rx->len, evt->data, evt->data_len);
    rx->len += evt->data_len;
    rx->buf[rx->len] = '\0';
    return ESP_OK;
}

/* ---------------------------------------------------------------- json helpers */

static void copy_str(char *dst, size_t dst_sz, const cJSON *node)
{
    dst[0] = '\0';
    if (cJSON_IsString(node) && node->valuestring != NULL) {
        strlcpy(dst, node->valuestring, dst_sz);
    }
}

static int get_int(const cJSON *parent, const char *key, int fallback)
{
    const cJSON *n = cJSON_GetObjectItemCaseSensitive(parent, key);
    return cJSON_IsNumber(n) ? n->valueint : fallback;
}

static void parse_booking(const cJSON *node, room_booking_t *out)
{
    copy_str(out->start, sizeof(out->start), cJSON_GetObjectItemCaseSensitive(node, "start"));
    copy_str(out->end, sizeof(out->end), cJSON_GetObjectItemCaseSensitive(node, "end"));
    copy_str(out->title, sizeof(out->title), cJSON_GetObjectItemCaseSensitive(node, "title"));
    out->start_min = get_int(node, "start_min", -1);
    out->end_min = get_int(node, "end_min", -1);
}

static esp_err_t parse_payload(const char *json, room_state_t *out)
{
    cJSON *root = cJSON_Parse(json);
    if (root == NULL) {
        ESP_LOGE(TAG, "payload is not valid JSON");
        return ESP_ERR_INVALID_RESPONSE;
    }

    /* Build into a local copy so a half-parsed payload never reaches the screen. */
    room_state_t s = {0};
    s.capacity = -1;
    s.free_for_min = -1;
    s.poll_after_sec = APP_POLL_SECONDS_DEFAULT;

    const cJSON *room = cJSON_GetObjectItemCaseSensitive(root, "room");
    if (!cJSON_IsObject(room)) {
        ESP_LOGE(TAG, "payload has no room object");
        cJSON_Delete(root);
        return ESP_ERR_INVALID_RESPONSE;
    }

    copy_str(s.room_name, sizeof(s.room_name), cJSON_GetObjectItemCaseSensitive(room, "name"));
    copy_str(s.location, sizeof(s.location), cJSON_GetObjectItemCaseSensitive(room, "location"));
    copy_str(s.property_name, sizeof(s.property_name),
             cJSON_GetObjectItemCaseSensitive(room, "property_name"));
    s.capacity = get_int(room, "capacity", -1);

    s.now_min = get_int(root, "now_min", 0);
    s.poll_after_sec = get_int(root, "poll_after_sec", APP_POLL_SECONDS_DEFAULT);

    const cJSON *state = cJSON_GetObjectItemCaseSensitive(root, "state");
    s.busy = cJSON_IsString(state) && strcmp(state->valuestring, "busy") == 0;

    const cJSON *current = cJSON_GetObjectItemCaseSensitive(root, "current");
    if (cJSON_IsObject(current)) {
        s.has_current = true;
        parse_booking(current, &s.current);
        s.current_ends_in_min = get_int(current, "ends_in_min", 0);
    }

    const cJSON *next = cJSON_GetObjectItemCaseSensitive(root, "next");
    if (cJSON_IsObject(next)) {
        s.has_next = true;
        parse_booking(next, &s.next);
        s.next_starts_in_min = get_int(next, "starts_in_min", 0);
    }

    const cJSON *free_for = cJSON_GetObjectItemCaseSensitive(root, "free_for_min");
    s.free_for_min = cJSON_IsNumber(free_for) ? free_for->valueint : -1;

    const cJSON *bookings = cJSON_GetObjectItemCaseSensitive(root, "bookings");
    if (cJSON_IsArray(bookings)) {
        int total = cJSON_GetArraySize(bookings);
        const cJSON *item = NULL;
        cJSON_ArrayForEach(item, bookings) {
            if (s.booking_count >= ROOM_MAX_BOOKINGS) break;
            parse_booking(item, &s.bookings[s.booking_count]);
            s.booking_count++;
        }
        s.bookings_truncated = total > s.booking_count ? total - s.booking_count : 0;
    }

    cJSON_Delete(root);

    if (s.room_name[0] == '\0') {
        ESP_LOGE(TAG, "payload has no room name");
        return ESP_ERR_INVALID_RESPONSE;
    }

    *out = s;
    return ESP_OK;
}

/* ---------------------------------------------------------------- fetch */

esp_err_t api_client_fetch(const char *base_url, const char *room_id, room_state_t *out)
{
    if (base_url == NULL || room_id == NULL || out == NULL) {
        return ESP_ERR_INVALID_ARG;
    }

    char url[256];
    int written = snprintf(url, sizeof(url), "%s/api/public/room-display/%s", base_url, room_id);
    if (written <= 0 || written >= (int)sizeof(url)) {
        ESP_LOGE(TAG, "url does not fit");
        return ESP_ERR_INVALID_ARG;
    }

    rx_buf_t rx = {
        .buf = calloc(1, APP_HTTP_MAX_RESPONSE),
        .cap = APP_HTTP_MAX_RESPONSE,
    };
    if (rx.buf == NULL) {
        return ESP_ERR_NO_MEM;
    }

    esp_http_client_config_t cfg = {
        .url = url,
        .method = HTTP_METHOD_GET,
        .timeout_ms = APP_HTTP_TIMEOUT_MS,
        .event_handler = http_event,
        .user_data = &rx,
        .buffer_size = APP_HTTP_RX_BUFFER,
        /*
         * Verify TLS against the bundled root store. Never swap this for
         * .skip_cert_common_name_check or a disabled check to "make it work" on a captive
         * network -- the panel would then trust anything on the LAN.
         */
        .crt_bundle_attach = esp_crt_bundle_attach,
        .disable_auto_redirect = false,
    };

    esp_http_client_handle_t client = esp_http_client_init(&cfg);
    if (client == NULL) {
        free(rx.buf);
        return ESP_FAIL;
    }

    esp_err_t err = esp_http_client_perform(client);
    int status = esp_http_client_get_status_code(client);
    esp_http_client_cleanup(client);

    if (err != ESP_OK) {
        ESP_LOGW(TAG, "request failed: %s", esp_err_to_name(err));
        free(rx.buf);
        return err;
    }

    if (status != 200) {
        ESP_LOGW(TAG, "HTTP %d for room %s", status, room_id);
        free(rx.buf);
        return ESP_ERR_INVALID_RESPONSE;
    }

    if (rx.overflow) {
        /* A truncated body would parse as malformed anyway; say why in the log. */
        ESP_LOGW(TAG, "response exceeded %d bytes", APP_HTTP_MAX_RESPONSE);
        free(rx.buf);
        return ESP_ERR_INVALID_SIZE;
    }

    err = parse_payload(rx.buf, out);
    free(rx.buf);
    return err;
}
