#include "../../tools/HostEffectMetadata.h"

namespace
{
constexpr HostEffectPreset kPresets[] = {
    {
        "warm",
        "Rolls off harsh highs and adds a little body after drive.",
        { 0.24f, 0.70f, 0.78f },
        std::nullopt,
    },
    {
        "cab",
        "Speaker-like post filter for taming fizzy overdrive top end.",
        { 0.38f, 0.58f, 0.82f },
        std::nullopt,
    },
    {
        "open",
        "Keeps more bite while still smoothing the highest edge.",
        { 0.64f, 0.46f, 0.76f },
        std::nullopt,
    },
};

constexpr HostEffectMetadata kMetadata = {
    "tone_shaper",
    {
      HostEffectParameterInfo{ "tone", "High-frequency contour from dark speaker-like rolloff to open top end." },
      HostEffectParameterInfo{ "body", "Low-mid weight after the tone shaping stage." },
      HostEffectParameterInfo{ "level", "Output level after shaping." },
    },
    kPresets,
};
}

const HostEffectMetadata& getHostEffectMetadata()
{
    return kMetadata;
}
