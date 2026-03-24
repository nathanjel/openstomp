#include "source/SelectedEffect.h"

#include "source/dsp/BasicFilters.h"
#include "source/dsp/EffectBase.h"
#include "source/dsp/Iir.h"
#include "source/dsp/Utils.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <span>

#ifndef FXPATCH_WORKING_BUFFER_OFFSET
#define FXPATCH_WORKING_BUFFER_OFFSET 0
#endif

#ifndef FXPATCH_WORKING_BUFFER_SIZE
#define FXPATCH_WORKING_BUFFER_SIZE Patch::kWorkingBufferSize
#endif

namespace
{
constexpr int kEffectWorkingBufferOffset = FXPATCH_WORKING_BUFFER_OFFSET;
constexpr int kEffectWorkingBufferSize = FXPATCH_WORKING_BUFFER_SIZE;
constexpr int kAnalysisBufferSamples = 2048;
constexpr int kTrackingDecimation = 2;
constexpr int kTrackerSampleRate = Patch::kSampleRate / kTrackingDecimation;
constexpr int kFastAnalysisIntervalSamples = 28;
constexpr int kSlowAnalysisIntervalSamples = 112;
constexpr int kWindowSize = 120;
constexpr int kMinLag = 36;
constexpr int kMaxLag = 270;
constexpr int kCoarseStep = 2;
constexpr int kPitchCaptureSamples = 1600;
constexpr int kFilterUpdateIntervalSamples = 12;
constexpr float kSmallPitchRatio = 1.0263f;
constexpr float kLargePitchRatio = 1.0842f;
constexpr float kHalfPi = 1.57079632679f;
constexpr float kTrackingSensitivity = 0.56f;
constexpr float kFixedMix = 0.72f;

static_assert(kEffectWorkingBufferOffset >= 0);
static_assert(kEffectWorkingBufferSize >= kAnalysisBufferSamples,
              "Guitar sample synth working buffer slice is too small.");
static_assert(kEffectWorkingBufferOffset + kEffectWorkingBufferSize <= Patch::kWorkingBufferSize);

float wrapPhase01(float phase)
{
    auto wrapped = std::fmod(phase, 1.0f);
    if (wrapped < 0.0f)
    {
        wrapped += 1.0f;
    }
    return wrapped;
}

float triangleWave(float phase)
{
    const auto wrapped = wrapPhase01(phase);
    return 1.0f - 4.0f * std::fabs(wrapped - 0.5f);
}

float sawWave(float phase)
{
    return 2.0f * wrapPhase01(phase) - 1.0f;
}

float pulseWave(float phase, float width)
{
    return wrapPhase01(phase) < width ? 1.0f : -1.0f;
}

float morphWave(float phase, float morph)
{
    const auto clampedMorph = std::clamp(morph, 0.0f, 1.0f);
    const auto triangle = triangleWave(phase);
    const auto saw = sawWave(phase);
    const auto square = pulseWave(phase, 0.5f);
    const auto pulseWidth = fxdsp::lerp(0.5f, 0.18f, std::clamp((clampedMorph - 0.6667f) / 0.3333f, 0.0f, 1.0f));
    const auto pulse = pulseWave(phase, pulseWidth);

    if (clampedMorph < 0.3333f)
    {
        return fxdsp::lerp(triangle, saw, clampedMorph / 0.3333f);
    }

    if (clampedMorph < 0.6667f)
    {
        return fxdsp::lerp(saw, square, (clampedMorph - 0.3333f) / 0.3333f);
    }

    return fxdsp::lerp(square, pulse, (clampedMorph - 0.6667f) / 0.3333f);
}

bool pitchWithinRatio(float a, float b, float ratioLimit)
{
    if (a <= 1.0f || b <= 1.0f)
    {
        return true;
    }

    const auto ratio = std::max(a, b) / std::min(a, b);
    return ratio <= ratioLimit;
}

float centsToRatio(float cents)
{
    return std::exp2(cents / 1200.0f);
}

enum class EnvelopeStage
{
    kIdle,
    kAttack,
    kDecay,
    kSustain,
    kRelease,
};
}

class GuitarSampleSynthEffect : public fxdsp::EffectBase
{
  public:
    void init() override
    {
        trackingDcBlocker.reset();
        trackingLowpass.reset();
        fastEnvelope.reset();
        slowEnvelope.reset();
        synthToneLeft.reset();
        synthToneRight.reset();
        voiceFilterLeft.reset();
        voiceFilterRight.reset();
        pitchSmoother.reset();
        applyDefaultParameterValues();
        resetTracking();
    }

    void setWorkingBuffer(std::span<float, kWorkingBufferSize> buffer) override
    {
        if (buffer.size() < kEffectWorkingBufferOffset + kAnalysisBufferSamples)
        {
            ready = false;
            return;
        }

        analysisBuffer = buffer.subspan(kEffectWorkingBufferOffset, kAnalysisBufferSamples);
        std::fill(analysisBuffer.begin(), analysisBuffer.end(), 0.0f);
        ready = true;
        resetTracking();
    }

    void processAudio(std::span<float> audioBufferLeft, std::span<float> audioBufferRight) override
    {
        if (!ready)
        {
            return;
        }

        const auto dryGain = std::cos(kFixedMix * kHalfPi);
        const auto wetGain = std::sin(kFixedMix * kHalfPi);

        for (auto leftIt = audioBufferLeft.begin(), rightIt = audioBufferRight.begin();
             leftIt != audioBufferLeft.end();
             ++leftIt, ++rightIt)
        {
            const auto inputLeft = *leftIt;
            const auto inputRight = *rightIt;
            const auto monoInput = 0.5f * (inputLeft + inputRight);
            const auto trackedInput = trackingLowpass.process(trackingDcBlocker.process(monoInput));

            const auto fast = fastEnvelope.process(monoInput);
            const auto slow = slowEnvelope.process(monoInput);
            const auto transient = std::max(fast - 0.82f * slow, 0.0f);

            const auto sustainTracking = voiceActive && noteAgeSamples >= kPitchCaptureSamples;
            const auto analysisInterval =
              sustainTracking ? kSlowAnalysisIntervalSamples : kFastAnalysisIntervalSamples;
            if (writeAnalysisSample(trackedInput) && analysisCountdown-- <= 0)
            {
                analysisCountdown = analysisInterval;
                updatePitchEstimate(fast);
            }

            if (retriggerHoldoffSamples > 0)
            {
                retriggerHoldoffSamples -= 1;
            }

            const auto onsetThreshold = 0.010f + 0.028f * (1.0f - kTrackingSensitivity);
            const auto sustainThreshold = 0.006f + 0.016f * (1.0f - kTrackingSensitivity);
            if (transient > onsetThreshold && pitchConfidence > 0.52f && retriggerHoldoffSamples == 0)
            {
                triggerVoice();
            }

            if (voiceActive)
            {
                noteAgeSamples += 1;
                if (trackedPitchHz > 40.0f)
                {
                    const auto inCaptureWindow =
                      noteAgeSamples < kPitchCaptureSamples || envelopeStage == EnvelopeStage::kAttack;
                    if (inCaptureWindow)
                    {
                        const auto glideRate = envelopeStage == EnvelopeStage::kAttack ? 0.18f : 0.09f;
                        currentPitchHz += glideRate * (trackedPitchHz - currentPitchHz);
                    }
                    else if (pitchConfidence > 0.72f && pitchWithinRatio(trackedPitchHz, currentPitchHz, kSmallPitchRatio))
                    {
                        currentPitchHz += 0.006f * (trackedPitchHz - currentPitchHz);
                    }
                }

                const auto sustainTarget = std::clamp(0.12f + 1.55f * fast, 0.10f, 0.78f);
                advanceEnvelope(sustainTarget, fast > sustainThreshold);
                pickEnvelope *= 0.968f;
                if (voiceEnvelope < 0.0006f)
                {
                    voiceEnvelope = 0.0f;
                    voiceActive = false;
                    envelopeStage = EnvelopeStage::kIdle;
                    noteAgeSamples = 0;
                }
            }

            auto synthSample = 0.0f;
            if (voiceActive && currentPitchHz > 20.0f)
            {
                const auto phaseIncrement = currentPitchHz / static_cast<float>(kSampleRate);
                const auto detunedIncrement = phaseIncrement * detuneRatio;
                const auto oscA = morphWave(voicePhase, waveMorphAmount);
                const auto oscB = morphWave(secondVoicePhase + 0.37f, waveMorphAmount);
                const auto stacked = dualVoiceEnabled ? 0.56f * (oscA + oscB) : oscA;
                const auto picked =
                  stacked + pickEnvelope * (0.08f + 0.12f * waveMorphAmount) * std::sin(6.0f * kHalfPi * voicePhase);
                synthSample = voiceEnvelope * picked;
                voicePhase = wrapPhase01(voicePhase + phaseIncrement);
                secondVoicePhase = wrapPhase01(secondVoicePhase + detunedIncrement);
            }

            updateVoiceFilter();
            const auto filtered = voiceFilterRight.process(voiceFilterLeft.process(synthSample));
            const auto wetLeft = synthToneLeft.process(filtered);
            const auto wetRight = synthToneRight.process(filtered);
            *leftIt = fxdsp::clampAudio(dryGain * inputLeft + wetGain * wetLeft);
            *rightIt = fxdsp::clampAudio(dryGain * inputRight + wetGain * wetRight);
        }
    }

    ParameterMetadata getParameterMetadata(int paramIdx) override
    {
        switch (paramIdx)
        {
        case 0:
            return ParameterMetadata{ 0.0f, 1.0f, 0.38f };
        case 1:
            return ParameterMetadata{ 0.0f, 1.0f, 0.54f };
        case 2:
            return ParameterMetadata{ 0.0f, 1.0f, 0.28f };
        default:
            return ParameterMetadata{ 0.0f, 1.0f, 0.0f };
        }
    }

    void setParamValue(int paramIdx, float value) override
    {
        const auto clampedValue = std::clamp(value, 0.0f, 1.0f);
        switch (paramIdx)
        {
        case 0:
            waveMorphAmount = clampedValue;
            updateVoice();
            break;
        case 1:
            cutoffAmount = clampedValue;
            updateVoice();
            break;
        case 2:
            resonanceAmount = clampedValue;
            updateVoice();
            break;
        default:
            break;
        }
    }

    void handleAction(int actionIdx) override
    {
        if (actionIdx == static_cast<int>(endless::ActionId::kLeftFootSwitchPress))
        {
            dualVoiceEnabled = !dualVoiceEnabled;
        }
    }

    Color getStateLedColor() override
    {
        return dualVoiceEnabled ? Color::kPastelGreen : Color::kLightBlueColor;
    }

  private:
    void updateVoice()
    {
        const auto fastAttackMs = 1.2f + 2.0f * (1.0f - kTrackingSensitivity);
        const auto fastReleaseMs = 18.0f + 60.0f * (1.0f - kTrackingSensitivity);
        const auto slowAttackMs = 12.0f + 24.0f * (1.0f - kTrackingSensitivity);
        const auto slowReleaseMs = 120.0f + 220.0f * (1.0f - kTrackingSensitivity);
        fastEnvelope.setTimesMs(fastAttackMs, fastReleaseMs);
        slowEnvelope.setTimesMs(slowAttackMs, slowReleaseMs);
        trackingLowpass.setCutoffHz(900.0f + 700.0f * kTrackingSensitivity);
        synthToneLeft.setCutoffHz(5600.0f);
        synthToneRight.setCutoffHz(5600.0f);
        pitchSmoother.setCutoffHz(26.0f + 34.0f * kTrackingSensitivity);
        targetFilterCutoffHz = 360.0f + 4200.0f * cutoffAmount;
        filterQ = 0.65f + 3.35f * resonanceAmount;
        attackRate = 0.28f + 0.18f * kTrackingSensitivity;
        decayRate = 0.040f + 0.030f * kTrackingSensitivity;
        sustainFollowRate = 0.010f + 0.014f * kTrackingSensitivity;
        releaseRate = 0.004f + 0.004f * kTrackingSensitivity;
        voiceFilterLeft.setCoefficients(fxdsp::makeLowpassBiquad(targetFilterCutoffHz, filterQ));
        voiceFilterRight.setCoefficients(fxdsp::makeLowpassBiquad(targetFilterCutoffHz, filterQ));
    }

    void resetTracking()
    {
        writeIndex = 0;
        analysisCountdown = kFastAnalysisIntervalSamples;
        trackingDecimationCounter = 0;
        trackingDcBlocker.reset();
        trackedPitchHz = 110.0f;
        currentPitchHz = 110.0f;
        pitchConfidence = 0.0f;
        voicePhase = 0.0f;
        secondVoicePhase = 0.0f;
        voiceEnvelope = 0.0f;
        pickEnvelope = 0.0f;
        detuneRatio = 1.0f;
        filterCutoffHz = 360.0f + 4200.0f * cutoffAmount;
        targetFilterCutoffHz = filterCutoffHz;
        filterUpdateCountdown = 0;
        voiceFilterLeft.reset();
        voiceFilterRight.reset();
        noteAgeSamples = 0;
        retriggerHoldoffSamples = 0;
        voiceActive = false;
        envelopeStage = EnvelopeStage::kIdle;
    }

    void triggerVoice()
    {
        const auto retriggering = voiceActive && voiceEnvelope > 0.06f;
        voiceActive = true;
        noteAgeSamples = 0;
        voiceEnvelope = std::max(voiceEnvelope, retriggering ? 0.10f : 0.02f);
        pickEnvelope = std::max(pickEnvelope, retriggering ? 0.34f : 0.82f);
        detuneRatio = centsToRatio(nextDetuneCents());
        if (!retriggering || currentPitchHz < 20.0f)
        {
            currentPitchHz = trackedPitchHz;
        }
        else
        {
            currentPitchHz += 0.22f * (trackedPitchHz - currentPitchHz);
        }

        envelopeStage = retriggering ? EnvelopeStage::kDecay : EnvelopeStage::kAttack;
        retriggerHoldoffSamples = retriggering ? 1600 : 1100;
        analysisCountdown = 0;
        filterUpdateCountdown = 0;
    }

    bool writeAnalysisSample(float sample)
    {
        trackingDecimationCounter += 1;
        if (trackingDecimationCounter < kTrackingDecimation)
        {
            return false;
        }

        trackingDecimationCounter = 0;
        analysisBuffer[writeIndex] = sample;
        writeIndex += 1;
        if (writeIndex >= static_cast<int>(analysisBuffer.size()))
        {
            writeIndex = 0;
        }

        return true;
    }

    float historySample(int backOffset) const
    {
        auto index = writeIndex - 1 - backOffset;
        while (index < 0)
        {
            index += static_cast<int>(analysisBuffer.size());
        }
        return analysisBuffer[static_cast<size_t>(index)];
    }

    void updatePitchEstimate(float envelope)
    {
        if (envelope < 0.008f)
        {
            pitchConfidence *= 0.85f;
            return;
        }

        float referenceEnergy = 1.0e-6f;
        for (int index = 0; index < kWindowSize; ++index)
        {
            const auto sample = historySample(index);
            referenceEnergy += sample * sample;
        }

        if (referenceEnergy < 0.002f)
        {
            pitchConfidence *= 0.9f;
            return;
        }

        auto bestLag = kMinLag;
        auto bestScore = -1.0f;

        for (int lag = kMinLag; lag <= kMaxLag; lag += kCoarseStep)
        {
            const auto score = computeCorrelationScore(lag, referenceEnergy);
            if (score > bestScore)
            {
                bestScore = score;
                bestLag = lag;
            }
        }

        const auto refineStart = std::max(kMinLag, bestLag - kCoarseStep);
        const auto refineEnd = std::min(kMaxLag, bestLag + kCoarseStep);
        for (int lag = refineStart; lag <= refineEnd; ++lag)
        {
            const auto score = computeCorrelationScore(lag, referenceEnergy);
            if (score > bestScore)
            {
                bestScore = score;
                bestLag = lag;
            }
        }

        const auto octaveLag = bestLag * 2;
        if (octaveLag <= kMaxLag)
        {
            const auto octaveScore = computeCorrelationScore(octaveLag, referenceEnergy);
            if (octaveScore > 0.92f * bestScore)
            {
                bestLag = octaveLag;
                bestScore = octaveScore;
            }
        }

        if (bestScore > 0.36f)
        {
            const auto estimatedPitch = static_cast<float>(kTrackerSampleRate) / static_cast<float>(bestLag);
            if (voiceActive && noteAgeSamples >= kPitchCaptureSamples)
            {
                if (!pitchWithinRatio(estimatedPitch, trackedPitchHz, kLargePitchRatio) && bestScore < 0.78f)
                {
                    pitchConfidence *= 0.96f;
                    return;
                }
            }

            const auto smoothedPitch = pitchSmoother.process(estimatedPitch);
            auto confidenceBlend = std::clamp((bestScore - 0.36f) / 0.34f, 0.16f, 0.70f);
            if (voiceActive && noteAgeSamples >= kPitchCaptureSamples)
            {
                confidenceBlend = std::min(confidenceBlend, 0.18f);
            }
            trackedPitchHz += confidenceBlend * (smoothedPitch - trackedPitchHz);
            pitchConfidence = bestScore;
        }
        else
        {
            pitchConfidence *= 0.9f;
        }
    }

    void advanceEnvelope(float sustainTarget, bool gateOpen)
    {
        switch (envelopeStage)
        {
        case EnvelopeStage::kIdle:
            voiceEnvelope = 0.0f;
            break;
        case EnvelopeStage::kAttack:
            voiceEnvelope += attackRate * (1.0f - voiceEnvelope);
            if (voiceEnvelope >= 0.96f)
            {
                envelopeStage = EnvelopeStage::kDecay;
            }
            break;
        case EnvelopeStage::kDecay:
            voiceEnvelope += decayRate * (sustainTarget - voiceEnvelope);
            if (voiceEnvelope <= sustainTarget + 0.015f)
            {
                envelopeStage = gateOpen ? EnvelopeStage::kSustain : EnvelopeStage::kRelease;
            }
            break;
        case EnvelopeStage::kSustain:
            if (!gateOpen)
            {
                envelopeStage = EnvelopeStage::kRelease;
            }
            else
            {
                voiceEnvelope += sustainFollowRate * (sustainTarget - voiceEnvelope);
            }
            break;
        case EnvelopeStage::kRelease:
            if (gateOpen && voiceEnvelope < 0.16f)
            {
                envelopeStage = EnvelopeStage::kSustain;
            }
            else
            {
                voiceEnvelope += releaseRate * (0.0f - voiceEnvelope);
            }
            break;
        }
    }

    void updateVoiceFilter()
    {
        const auto noteCutoff =
          currentPitchHz * (1.4f + 2.6f * cutoffAmount) + 220.0f + 2800.0f * cutoffAmount + 420.0f * pickEnvelope;
        targetFilterCutoffHz = std::clamp(noteCutoff, 180.0f, 7600.0f);
        filterCutoffHz += 0.10f * (targetFilterCutoffHz - filterCutoffHz);

        if (filterUpdateCountdown-- > 0)
        {
            return;
        }

        filterUpdateCountdown = kFilterUpdateIntervalSamples;
        const auto coefficients = fxdsp::makeLowpassBiquad(filterCutoffHz, filterQ);
        voiceFilterLeft.setCoefficients(coefficients);
        voiceFilterRight.setCoefficients(coefficients);
    }

    float computeCorrelationScore(int lag, float referenceEnergy) const
    {
        float correlation = 0.0f;
        float lagEnergy = 1.0e-6f;
        for (int index = 0; index < kWindowSize; ++index)
        {
            const auto current = historySample(index);
            const auto delayed = historySample(index + lag);
            correlation += current * delayed;
            lagEnergy += delayed * delayed;
        }

        auto score = correlation / std::sqrt(referenceEnergy * lagEnergy);
        const auto lagBias = 1.0f + 0.03f * (static_cast<float>(lag - kMinLag) / static_cast<float>(kMaxLag - kMinLag));
        return score * lagBias;
    }

    float nextDetuneCents()
    {
        randomState = randomState * 1664525u + 1013904223u;
        const auto normalized =
          static_cast<float>((randomState >> 8) & 0x00FFFFFFu) / static_cast<float>(0x01000000u);
        return -10.0f + 20.0f * normalized;
    }

    std::span<float> analysisBuffer{};
    int writeIndex = 0;
    int analysisCountdown = kFastAnalysisIntervalSamples;
    int trackingDecimationCounter = 0;
    int retriggerHoldoffSamples = 0;
    fxdsp::DcBlocker trackingDcBlocker;
    fxdsp::OnePoleLowpass trackingLowpass;
    fxdsp::EnvelopeFollower fastEnvelope;
    fxdsp::EnvelopeFollower slowEnvelope;
    fxdsp::OnePoleLowpass synthToneLeft;
    fxdsp::OnePoleLowpass synthToneRight;
    fxdsp::Biquad voiceFilterLeft;
    fxdsp::Biquad voiceFilterRight;
    fxdsp::OnePoleLowpass pitchSmoother;
    float waveMorphAmount = 0.38f;
    float cutoffAmount = 0.54f;
    float resonanceAmount = 0.28f;
    float trackedPitchHz = 110.0f;
    float currentPitchHz = 110.0f;
    float pitchConfidence = 0.0f;
    float voicePhase = 0.0f;
    float secondVoicePhase = 0.0f;
    float voiceEnvelope = 0.0f;
    float pickEnvelope = 0.0f;
    float detuneRatio = 1.0f;
    float filterCutoffHz = 1600.0f;
    float targetFilterCutoffHz = 1600.0f;
    float filterQ = 0.85f;
    int noteAgeSamples = 0;
    int filterUpdateCountdown = 0;
    float attackRate = 0.22f;
    float decayRate = 0.028f;
    float sustainFollowRate = 0.014f;
    float releaseRate = 0.006f;
    uint32_t randomState = 0x1234ABCDu;
    EnvelopeStage envelopeStage = EnvelopeStage::kIdle;
    bool dualVoiceEnabled = true;
    bool voiceActive = false;
    bool ready = false;
};

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static GuitarSampleSynthEffect effect;
    return &effect;
}
