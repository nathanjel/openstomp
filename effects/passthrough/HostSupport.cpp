#include "../../tools/HostEffectMetadata.h"

namespace
{
constexpr HostEffectPreset kPresets[] = {
    {
        "unity",
        "No processing, useful as a baseline render.",
        { std::nullopt, std::nullopt, std::nullopt },
        std::nullopt,
    },
};

constexpr HostEffectMetadata kMetadata = {
    "passthrough",
    {
      HostEffectParameterInfo{ "unused-left", "Unused by this effect." },
      HostEffectParameterInfo{ "unused-mid", "Unused by this effect." },
      HostEffectParameterInfo{ "unused-right", "Unused by this effect." },
    },
    kPresets,
};
}

const HostEffectMetadata& getHostEffectMetadata()
{
    return kMetadata;
}
