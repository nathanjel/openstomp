#include "Effect.h"

#include "../../source/dsp/EffectDsp.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <limits>

namespace
{
struct CalibrationWindow
{
    float average = 0.0f;
    float peak = 0.0f;
};

constexpr int kAnalysisWindowSamples = 1500;
constexpr int kCalibrationSearchLimitSamples = Patch::kSampleRate;
constexpr int kCalibrationWindowCapacity =
  (kCalibrationSearchLimitSamples + kAnalysisWindowSamples - 1) / kAnalysisWindowSamples;
constexpr float kNoiseFloorPercentile = 0.30f;
constexpr float kFallbackNoiseFloor = 0.0015f;
constexpr float kLowBandCutoffHz = 160.0f;
constexpr float kMidBandCutoffHz = 4200.0f;
constexpr float kLowBandWeight = 0.18f;
constexpr float kMidBandWeight = 1.00f;
constexpr float kHighBandWeight = 0.22f;
constexpr float kMinimumAcceptedRatio = 1.9f;
constexpr float kRatioMultiplier = 1.35f;

float makeTimeCoefficient(float timeMs)
{
    auto clampedTimeMs = std::max(timeMs, 0.5f);
    return std::exp(-1.0f / ((clampedTimeMs * 0.001f) * static_cast<float>(Patch::kSampleRate)));
}
}

class SmartNoiseGateEffect : public Patch
{
  public:
    void init() override
    {
        levelFollower.reset();
        lowBandDetector.reset();
        midBandDetector.reset();
        lowBandDetector.setCutoffHz(kLowBandCutoffHz);
        midBandDetector.setCutoffHz(kMidBandCutoffHz);
        currentGain = 1.0f;
        analysisWindowFill = 0;
        analysisWindowSum = 0.0f;
        analysisWindowPeak = 0.0f;
        calibrationSampleCount = 0;
        calibrationWindowCount = 0;
        gateCalibrated = false;
        calibrationFinished = false;
        learnedNoiseFloor = kFallbackNoiseFloor;
        updateLearnedThreshold();
        setParamValue(0, getParameterMetadata(0).defaultValue);
        setParamValue(1, getParameterMetadata(1).defaultValue);
        setParamValue(2, getParameterMetadata(2).defaultValue);
    }

    void setWorkingBuffer(std::span<float, kWorkingBufferSize> /* buffer */) override {}

    void processAudio(std::span<float> audioBufferLeft, std::span<float> audioBufferRight) override
    {
        for (auto leftIt = audioBufferLeft.begin(), rightIt = audioBufferRight.begin();
             leftIt != audioBufferLeft.end();
             ++leftIt, ++rightIt)
        {
            auto inputLeft = *leftIt;
            auto inputRight = *rightIt;
            auto detectorSource = 0.5f * (inputLeft + inputRight);
            auto detectorInput = computeWeightedCalibrationSignal(detectorSource);

            if (!calibrationFinished)
            {
                analyzeCalibrationSample(detectorInput);
            }

            auto level = levelFollower.process(detectorInput);
            auto gainTarget = 1.0f;

            if (gateCalibrated)
            {
                auto openThreshold = learnedThreshold * 1.10f;
                auto closeThreshold = learnedThreshold * 0.88f;

                if (gateOpen)
                {
                    if (level < closeThreshold)
                    {
                        gateOpen = false;
                    }
                }
                else if (level > openThreshold)
                {
                    gateOpen = true;
                }

                gainTarget = gateOpen ? 1.0f : closedGain;
            }

            auto smoothingCoefficient = gainTarget > currentGain ? attackCoefficient : releaseCoefficient;
            currentGain = gainTarget + smoothingCoefficient * (currentGain - gainTarget);

            *leftIt = fxdsp::clampAudio(currentGain * inputLeft);
            *rightIt = fxdsp::clampAudio(currentGain * inputRight);
        }
    }

    ParameterMetadata getParameterMetadata(int paramIdx) override
    {
        switch (paramIdx)
        {
        case 0:
            return ParameterMetadata{ 0.0f, 1.0f, 0.50f };
        case 1:
            return ParameterMetadata{ 0.0f, 1.0f, 0.45f };
        case 2:
            return ParameterMetadata{ 0.0f, 1.0f, 0.82f };
        default:
            return ParameterMetadata{ 0.0f, 1.0f, 0.0f };
        }
    }

    void setParamValue(int paramIdx, float value) override
    {
        auto clampedValue = std::clamp(value, 0.0f, 1.0f);

        switch (paramIdx)
        {
        case 0:
            sensitivity = clampedValue;
            updateLearnedThreshold();
            break;
        case 1:
            releaseAmount = clampedValue;
            levelFollower.setTimesMs(0.6f, 18.0f + 160.0f * (1.0f - releaseAmount));
            attackCoefficient = makeTimeCoefficient(0.35f);
            releaseCoefficient = makeTimeCoefficient(8.0f + 210.0f * releaseAmount);
            break;
        case 2:
            depth = clampedValue;
            closedGain = std::pow(10.0f, -4.0f * depth);
            break;
        default:
            break;
        }
    }

    void handleAction(int /* actionIdx */) override {}

    Color getStateLedColor() override
    {
        if (!gateCalibrated)
        {
            return Color::kDimYellow;
        }

        return gateOpen ? Color::kLightGreen : Color::kDarkRed;
    }

  private:
    float computeWeightedCalibrationSignal(float input)
    {
        auto lowBand = lowBandDetector.process(input);
        auto lowAndMid = midBandDetector.process(input);
        auto midBand = lowAndMid - lowBand;
        auto highBand = input - lowAndMid;

        return kLowBandWeight * std::fabs(lowBand) +
               kMidBandWeight * std::fabs(midBand) +
               kHighBandWeight * std::fabs(highBand);
    }

    void analyzeCalibrationSample(float detectorInput)
    {
        analysisWindowSum += detectorInput;
        analysisWindowPeak = std::max(analysisWindowPeak, detectorInput);
        ++analysisWindowFill;
        ++calibrationSampleCount;

        if (analysisWindowFill < kAnalysisWindowSamples)
        {
            if (calibrationSampleCount >= kCalibrationSearchLimitSamples)
            {
                finalizeCalibration();
            }
            return;
        }

        auto windowAverage = analysisWindowSum / static_cast<float>(kAnalysisWindowSamples);
        if (calibrationWindowCount < kCalibrationWindowCapacity)
        {
            calibrationWindows[calibrationWindowCount] = CalibrationWindow{ windowAverage, analysisWindowPeak };
            ++calibrationWindowCount;
        }

        analysisWindowFill = 0;
        analysisWindowSum = 0.0f;
        analysisWindowPeak = 0.0f;

        if (calibrationSampleCount >= kCalibrationSearchLimitSamples)
        {
            finalizeCalibration();
        }
    }

    void finalizeCalibration()
    {
        if (calibrationWindowCount > 0)
        {
            recomputeNoiseFloor();
        }
        else
        {
            learnedNoiseFloor = kFallbackNoiseFloor;
        }
        gateCalibrated = true;
        gateOpen = false;
        calibrationFinished = true;
        updateLearnedThreshold();
    }

    void recomputeNoiseFloor()
    {
        if (calibrationWindowCount <= 0)
        {
            learnedNoiseFloor = kFallbackNoiseFloor;
            return;
        }

        auto sortedWindows = calibrationWindows;
        std::sort(sortedWindows.begin(),
                  sortedWindows.begin() + calibrationWindowCount,
                  [](const CalibrationWindow& left, const CalibrationWindow& right) {
                      return left.average < right.average;
                  });

        auto candidateWindowCount =
          std::max(1, static_cast<int>(std::ceil(static_cast<float>(calibrationWindowCount) * kNoiseFloorPercentile)));
        std::array<float, kCalibrationWindowCapacity> candidateRatios{};
        for (int idx = 0; idx < candidateWindowCount; ++idx)
        {
            candidateRatios[idx] =
              sortedWindows[idx].peak / std::max(sortedWindows[idx].average, 0.00001f);
        }
        std::sort(candidateRatios.begin(), candidateRatios.begin() + candidateWindowCount);

        auto medianRatio = candidateRatios[candidateWindowCount / 2];
        auto acceptedRatioLimit = std::max(kMinimumAcceptedRatio, medianRatio * kRatioMultiplier);
        auto accumulatedNoiseFloor = 0.0f;
        auto acceptedWindowCount = 0;

        for (int idx = 0; idx < candidateWindowCount; ++idx)
        {
            auto ratio = sortedWindows[idx].peak / std::max(sortedWindows[idx].average, 0.00001f);
            if (ratio <= acceptedRatioLimit)
            {
                accumulatedNoiseFloor += sortedWindows[idx].average;
                ++acceptedWindowCount;
            }
        }

        if (acceptedWindowCount <= 0)
        {
            for (int idx = 0; idx < candidateWindowCount; ++idx)
            {
                accumulatedNoiseFloor += sortedWindows[idx].average;
            }
            acceptedWindowCount = candidateWindowCount;
        }

        learnedNoiseFloor = accumulatedNoiseFloor / static_cast<float>(acceptedWindowCount);
    }

    void updateLearnedThreshold()
    {
        auto thresholdMultiplier = 1.25f + 4.25f * sensitivity;
        learnedThreshold = std::max(0.0006f, learnedNoiseFloor * thresholdMultiplier);
    }

    fxdsp::EnvelopeFollower levelFollower;
    fxdsp::OnePoleLowpass lowBandDetector;
    fxdsp::OnePoleLowpass midBandDetector;
    std::array<CalibrationWindow, kCalibrationWindowCapacity> calibrationWindows{};
    float currentGain = 1.0f;
    float closedGain = 0.001f;
    float learnedNoiseFloor = kFallbackNoiseFloor;
    float learnedThreshold = 0.002f;
    float sensitivity = 0.50f;
    float releaseAmount = 0.45f;
    float depth = 0.82f;
    float analysisWindowSum = 0.0f;
    float analysisWindowPeak = 0.0f;
    float attackCoefficient = 0.0f;
    float releaseCoefficient = 0.0f;
    int analysisWindowFill = 0;
    int calibrationSampleCount = 0;
    int calibrationWindowCount = 0;
    bool gateCalibrated = false;
    bool calibrationFinished = false;
    bool gateOpen = true;
};

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static SmartNoiseGateEffect effect;
    return &effect;
}
