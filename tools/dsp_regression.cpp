#include "source/dsp/EffectDsp.h"

#include <cmath>
#include <iostream>
#include <string_view>

namespace
{
constexpr float kToleranceTight = 1.0e-6f;
constexpr float kToleranceLookupAbsolute = 2.0e-4f;
constexpr float kToleranceLookupRelative = 1.5e-3f;

bool expectNear(std::string_view label, float actual, float expected, float tolerance)
{
    auto error = std::fabs(actual - expected);
    if (error > tolerance)
    {
        std::cerr << label << " failed: expected " << expected << ", got " << actual << ", error " << error
                  << ", tolerance " << tolerance << '\n';
        return false;
    }

    return true;
}

bool expectNearMixed(std::string_view label, float actual, float expected, float absoluteTolerance, float relativeTolerance)
{
    auto error = std::fabs(actual - expected);
    auto tolerance = std::max(absoluteTolerance, relativeTolerance * std::fabs(expected));
    if (error > tolerance)
    {
        std::cerr << label << " failed: expected " << expected << ", got " << actual << ", error " << error
                  << ", tolerance " << tolerance << '\n';
        return false;
    }

    return true;
}

bool testSineLfoMatchesReference()
{
    fxdsp::SineLfo lfo;
    constexpr float rateHz = 1.73f;
    constexpr float phaseOffset = 0.37f;
    lfo.reset(phaseOffset);
    lfo.setRateHz(rateHz);

    auto referencePhase = fxdsp::wrapPhase(phaseOffset);
    auto increment = fxdsp::kTwoPi * rateHz / static_cast<float>(Patch::kSampleRate);

    for (int sampleIndex = 0; sampleIndex < 4096; ++sampleIndex)
    {
        auto actual = lfo.next();
        auto expected = std::sin(referencePhase);
        if (!expectNear("SineLfo reference", actual, expected, kToleranceTight))
        {
            return false;
        }

        referencePhase = fxdsp::wrapPhase(referencePhase + increment);
    }

    return true;
}

bool testSineLfoPhaseOffset()
{
    fxdsp::SineLfo lfo;
    constexpr float rateHz = 0.84f;
    constexpr float initialPhase = 1.11f;
    constexpr float samplePhaseOffset = 0.58f;
    lfo.reset(initialPhase);
    lfo.setRateHz(rateHz);

    auto referencePhase = fxdsp::wrapPhase(initialPhase);
    auto increment = fxdsp::kTwoPi * rateHz / static_cast<float>(Patch::kSampleRate);

    for (int sampleIndex = 0; sampleIndex < 4096; ++sampleIndex)
    {
        auto actual = lfo.next(samplePhaseOffset);
        auto expected = std::sin(referencePhase + samplePhaseOffset);
        if (!expectNear("SineLfo phase offset", actual, expected, kToleranceTight))
        {
            return false;
        }

        referencePhase = fxdsp::wrapPhase(referencePhase + increment);
    }

    return true;
}

bool testSinhCoshLookupAccuracy()
{
    for (int milli = -8000; milli <= 8000; ++milli)
    {
        auto input = static_cast<float>(milli) * 0.001f;
        float approxSinh = 0.0f;
        float approxCosh = 0.0f;
        fxdsp::SinhCoshLookup::lookup(input, approxSinh, approxCosh);

        auto expectedSinh = std::sinh(input);
        auto expectedCosh = std::cosh(input);
        if (!expectNearMixed("Sinh lookup",
                             approxSinh,
                             expectedSinh,
                             kToleranceLookupAbsolute,
                             kToleranceLookupRelative) ||
            !expectNearMixed("Cosh lookup",
                             approxCosh,
                             expectedCosh,
                             kToleranceLookupAbsolute,
                             kToleranceLookupRelative))
        {
            return false;
        }
    }

    return true;
}
}

int main()
{
    if (!testSineLfoMatchesReference() || !testSineLfoPhaseOffset() || !testSinhCoshLookupAccuracy())
    {
        return 1;
    }

    std::cout << "DSP regression checks passed.\n";
    return 0;
}
