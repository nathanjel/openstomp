#include "../../tools/HostEffectMetadata.h"

namespace
{
constexpr HostEffectPreset kPresets[] = {
    {
        "funk",
        "Snappy envelope sweep with a bright wet mix.",
        { 0.72f, 0.72f, 0.76f },
        std::nullopt,
    },
    {
        "smooth",
        "Rounder response and a slightly gentler blend.",
        { 0.48f, 0.34f, 0.58f },
        std::nullopt,
    },
    {
        "quack",
        "More sweep depth and a slower release for vowel-like peaks.",
        { 0.84f, 0.46f, 0.82f },
        std::nullopt,
    },
};

constexpr HostEffectMetadata kMetadata = {
    "auto_wah",
    {
      HostEffectParameterInfo{ "amount", "Sweep depth and resonance feel of the wah." },
      HostEffectParameterInfo{ "speed", "How quickly the envelope opens and falls back." },
      HostEffectParameterInfo{ "mix", "Dry and filtered signal balance." },
    },
    kPresets,
};
}

const HostEffectMetadata& getHostEffectMetadata()
{
    return kMetadata;
}
