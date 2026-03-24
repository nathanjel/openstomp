#include "../../tools/HostEffectMetadata.h"

namespace
{
constexpr HostEffectPreset kPresets[] = {
    {
        "tight",
        "Assertive cleanup with a short release and deep attenuation.",
        { 0.62f, 0.26f, 0.92f },
        std::nullopt,
    },
    {
        "natural",
        "Balanced threshold offset and smoother decay.",
        { 0.48f, 0.52f, 0.74f },
        std::nullopt,
    },
    {
        "soft",
        "Lighter cleanup that leaves more tail intact.",
        { 0.28f, 0.70f, 0.48f },
        std::nullopt,
    },
};

constexpr HostEffectMetadata kMetadata = {
    "smart_noise_gate",
    {
      HostEffectParameterInfo{ "sensitivity", "Offset above the learned startup noise floor." },
      HostEffectParameterInfo{ "release", "How quickly the gate closes after the signal falls." },
      HostEffectParameterInfo{ "depth", "How much attenuation is applied when the gate is closed." },
    },
    kPresets,
};
}

const HostEffectMetadata& getHostEffectMetadata()
{
    return kMetadata;
}
