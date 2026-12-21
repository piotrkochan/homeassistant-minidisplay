#include <cassert>
#include <cstring>

#include "StatusValue.h"

int main() {
  StaticJsonDocument<256> document;
  JsonObject card = document.to<JsonObject>();
  assert(strcmp(statusValueText(card, "on"), "On") == 0);
  assert(strcmp(statusValueText(card, "off"), "Off") == 0);

  card["onText"] = "Online";
  card["offText"] = "Offline";
  for (const char *state : {"on", "ON", "true", "True", "1", "open", "OPEN",
                            "home", "Home"}) {
    assert(strcmp(statusValueText(card, state), "Online") == 0);
  }
  for (const char *state : {"off", "false", "0", "closed", "not_home", ""}) {
    assert(strcmp(statusValueText(card, state), "Offline") == 0);
  }

  card["onText"] = "";
  assert(strcmp(statusValueText(card, "on"), "") == 0);
  card.remove("offText");
  assert(strcmp(statusValueText(card, "off"), "Off") == 0);
}
