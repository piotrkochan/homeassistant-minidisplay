#pragma once

#include <ArduinoJson.h>
#include <cstring>
#include <strings.h>

inline const char *statusValueText(JsonObjectConst card, const char *state) {
  const bool on = strcasecmp(state, "on") == 0 ||
                  strcasecmp(state, "true") == 0 ||
                  strcmp(state, "1") == 0 ||
                  strcasecmp(state, "open") == 0 ||
                  strcasecmp(state, "home") == 0;
  return on ? (card["onText"] | "On") : (card["offText"] | "Off");
}
