#include "../../tools/HostEffectMetadata.h"

namespace
{
constexpr HostEffectPreset kPresets[] = {
    {
        "tight",
        "Controlled repeats with moderate tape character.",
        { 0.44f, 0.22f, 0.26f },
        120.0f,
    },
    {
        "washed",
        "Broader ambience with a wetter balance.",
        { 0.72f, 0.42f, 0.52f },
        96.0f,
    },
    {
        "dub",
        "Long repeats, heavier drive, slower tap.",
        { 0.82f, 0.58f, 0.48f },
        82.0f,
    },
};

constexpr HostEffectMetadata kMetadata = {
    "tape_delay",
    {
      HostEffectParameterInfo{ "feedback", "How much delayed signal is written back into the tape loop." },
      HostEffectParameterInfo{ "saturation", "Drive on the write head, with a touch more wobble." },
      HostEffectParameterInfo{ "mix", "Dry/wet balance at the output." },
    },
    kPresets,
};
}

const HostEffectMetadata& getHostEffectMetadata()
{
    return kMetadata;
}
