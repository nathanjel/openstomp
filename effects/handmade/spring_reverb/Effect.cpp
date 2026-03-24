#include "source/SelectedEffect.h"

#include "source/dsp/BasicFilters.h"
#include "source/dsp/EffectBase.h"
#include "source/dsp/Utils.h"

#include <algorithm>
#include <array>
#include <cmath>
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

constexpr int kBranchCount = 4;
constexpr int kDelay0Samples = 1747;
constexpr int kDelay1Samples = 2203;
constexpr int kDelay2Samples = 2671;
constexpr int kDelay3Samples = 3251;
constexpr int kRequiredWorkingBufferFloats = kDelay0Samples + kDelay1Samples + kDelay2Samples + kDelay3Samples;
constexpr float kHalfPi = 1.57079632679f;

static_assert(kEffectWorkingBufferOffset >= 0);
static_assert(kEffectWorkingBufferSize >= kRequiredWorkingBufferFloats,
              "Spring reverb working buffer slice is too small.");
static_assert(kEffectWorkingBufferOffset + kEffectWorkingBufferSize <= Patch::kWorkingBufferSize);

float makePostToneCutoff(float toneAmount)
{
    return 1600.0f + 6200.0f * std::pow(toneAmount, 1.7f);
}

float makeBranchDampingCutoff(float toneAmount)
{
    return 1800.0f + 4200.0f * std::pow(toneAmount, 1.3f);
}

class FirstOrderAllpass
{
  public:
    void reset()
    {
        previousInput = 0.0f;
        previousOutput = 0.0f;
    }

    void setCoefficient(float nextCoefficient)
    {
        coefficient = std::clamp(nextCoefficient, -0.95f, 0.95f);
    }

    float process(float input)
    {
        const auto output = -coefficient * input + previousInput + coefficient * previousOutput;
        previousInput = input;
        previousOutput = output;
        return output;
    }

  private:
    float coefficient = 0.5f;
    float previousInput = 0.0f;
    float previousOutput = 0.0f;
};

class ShortDelayLine
{
  public:
    void attach(std::span<float> nextStorage)
    {
        storage = nextStorage;
        clear();
    }

    void clear()
    {
        std::fill(storage.begin(), storage.end(), 0.0f);
        writeIndex = 0;
    }

    float process(float input)
    {
        if (storage.empty())
        {
            return input;
        }

        const auto output = storage[writeIndex];
        storage[writeIndex] = input;
        writeIndex += 1;
        if (writeIndex >= storage.size())
        {
            writeIndex = 0;
        }
        return output;
    }

  private:
    std::span<float> storage{};
    size_t writeIndex = 0;
};

struct SpringBranch
{
    ShortDelayLine delay;
    FirstOrderAllpass inputAllpassA;
    FirstOrderAllpass inputAllpassB;
    FirstOrderAllpass inputAllpassC;
    fxdsp::OnePoleLowpass damping;
    float lastOutput = 0.0f;
};

class SpringReverbEffect : public fxdsp::EffectBase
{
  public:
    void init() override
    {
        resetState();
        applyDefaultParameterValues();
    }

    void setWorkingBuffer(std::span<float, kWorkingBufferSize> buffer) override
    {
        if (buffer.size() < kEffectWorkingBufferOffset + kRequiredWorkingBufferFloats)
        {
            ready = false;
            return;
        }

        auto effectBuffer = buffer.subspan(kEffectWorkingBufferOffset, kRequiredWorkingBufferFloats);
        size_t offset = 0;
        attachBranchBuffer(branches[0], effectBuffer.subspan(offset, kDelay0Samples));
        offset += kDelay0Samples;
        attachBranchBuffer(branches[1], effectBuffer.subspan(offset, kDelay1Samples));
        offset += kDelay1Samples;
        attachBranchBuffer(branches[2], effectBuffer.subspan(offset, kDelay2Samples));
        offset += kDelay2Samples;
        attachBranchBuffer(branches[3], effectBuffer.subspan(offset, kDelay3Samples));
        ready = true;
        resetState();
        updateVoice();
    }

    void processAudio(std::span<float> audioBufferLeft, std::span<float> audioBufferRight) override
    {
        if (!ready)
        {
            return;
        }

        const auto dryGain = std::cos(mixAmount * kHalfPi);
        const auto wetGain = std::sin(mixAmount * kHalfPi);

        for (auto leftIt = audioBufferLeft.begin(), rightIt = audioBufferRight.begin();
             leftIt != audioBufferLeft.end();
             ++leftIt, ++rightIt)
        {
            const auto dryLeft = *leftIt;
            const auto dryRight = *rightIt;
            const auto monoInput = 0.5f * (dryLeft + dryRight);
            const auto body = inputBodyFilter.process(monoInput);
            const auto tankInput = inputDcBlocker.process(monoInput - inputBodyReject * body);
            const auto attack = tankInput - exciterFollower.process(tankInput);
            const auto transient = dripEnvelope.process(std::fabs(attack));
            const auto drip = dripFilter.process(attack) * std::min(1.0f, 2.2f * transient);
            const auto excited =
              inputDrive * (0.88f * tankInput + 0.34f * attack + dripAmount * drip);

            const auto feedback0 = 0.28f * (branches[1].lastOutput - branches[2].lastOutput + branches[3].lastOutput);
            const auto feedback1 = 0.28f * (branches[2].lastOutput - branches[3].lastOutput + branches[0].lastOutput);
            const auto feedback2 = 0.28f * (branches[3].lastOutput - branches[0].lastOutput + branches[1].lastOutput);
            const auto feedback3 = 0.28f * (branches[0].lastOutput - branches[1].lastOutput + branches[2].lastOutput);

            processBranch(branches[0], excited * 0.92f + feedbackAmount * feedback0);
            processBranch(branches[1], excited * 0.86f + feedbackAmount * feedback1);
            processBranch(branches[2], excited * 0.74f + feedbackAmount * feedback2);
            processBranch(branches[3], excited * 0.68f + feedbackAmount * feedback3);

            const auto wetLeft =
              postToneLeft.process(0.62f * branches[0].lastOutput + 0.34f * branches[2].lastOutput -
                                   0.18f * branches[1].lastOutput + 0.12f * branches[3].lastOutput);
            const auto wetRight =
              postToneRight.process(0.62f * branches[1].lastOutput + 0.34f * branches[3].lastOutput -
                                    0.18f * branches[2].lastOutput + 0.12f * branches[0].lastOutput);

            *leftIt = fxdsp::clampAudio(dryGain * dryLeft + wetGain * wetLevel * wetLeft);
            *rightIt = fxdsp::clampAudio(dryGain * dryRight + wetGain * wetLevel * wetRight);
        }
    }

    ParameterMetadata getParameterMetadata(int paramIdx) override
    {
        switch (paramIdx)
        {
        case 0:
            return ParameterMetadata{ 0.0f, 1.0f, 0.44f };
        case 1:
            return ParameterMetadata{ 0.0f, 1.0f, 0.38f };
        case 2:
            return ParameterMetadata{ 0.0f, 1.0f, 0.34f };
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
            dwellAmount = clampedValue;
            updateVoice();
            break;
        case 1:
            toneAmount = clampedValue;
            updateVoice();
            break;
        case 2:
            mixAmount = clampedValue;
            break;
        default:
            break;
        }
    }

    Color getStateLedColor() override
    {
        return Color::kDimBlue;
    }

  private:
    static void attachBranchBuffer(SpringBranch& branch, std::span<float> storage)
    {
        branch.delay.attach(storage);
    }

    void resetState()
    {
        for (auto& branch : branches)
        {
            branch.delay.clear();
            branch.inputAllpassA.reset();
            branch.inputAllpassB.reset();
            branch.inputAllpassC.reset();
            branch.damping.reset();
            branch.lastOutput = 0.0f;
        }
        inputDcBlocker.reset();
        inputBodyFilter.reset();
        exciterFollower.reset();
        dripEnvelope.reset();
        dripFilter.reset();
        postToneLeft.reset();
        postToneRight.reset();
    }

    void updateVoice()
    {
        const auto branchDampingCutoff = makeBranchDampingCutoff(toneAmount);
        const auto postToneCutoff = makePostToneCutoff(toneAmount);
        const auto inputBodyCutoff = 220.0f + 260.0f * (1.0f - toneAmount);

        branches[0].damping.setCutoffHz(branchDampingCutoff * 1.10f);
        branches[1].damping.setCutoffHz(branchDampingCutoff * 0.98f);
        branches[2].damping.setCutoffHz(branchDampingCutoff * 0.88f);
        branches[3].damping.setCutoffHz(branchDampingCutoff * 0.80f);

        branches[0].inputAllpassA.setCoefficient(0.74f);
        branches[0].inputAllpassB.setCoefficient(0.53f);
        branches[0].inputAllpassC.setCoefficient(0.31f);
        branches[1].inputAllpassA.setCoefficient(0.69f);
        branches[1].inputAllpassB.setCoefficient(0.47f);
        branches[1].inputAllpassC.setCoefficient(0.27f);
        branches[2].inputAllpassA.setCoefficient(0.72f);
        branches[2].inputAllpassB.setCoefficient(0.51f);
        branches[2].inputAllpassC.setCoefficient(0.29f);
        branches[3].inputAllpassA.setCoefficient(0.67f);
        branches[3].inputAllpassB.setCoefficient(0.44f);
        branches[3].inputAllpassC.setCoefficient(0.25f);

        postToneLeft.setCutoffHz(postToneCutoff);
        postToneRight.setCutoffHz(postToneCutoff * 0.92f);
        inputBodyFilter.setCutoffHz(inputBodyCutoff);
        exciterFollower.setCutoffHz(900.0f + 1200.0f * toneAmount);
        dripEnvelope.setCutoffHz(42.0f + 56.0f * dwellAmount);
        dripFilter.setFrequencyAndDamping(2100.0f + 1800.0f * toneAmount, 0.72f);

        feedbackAmount = 0.46f + 0.42f * std::pow(dwellAmount, 1.2f);
        wetLevel = 0.70f + 0.28f * dwellAmount;
        inputDrive = 1.0f + 0.34f * dwellAmount;
        inputBodyReject = 0.48f + 0.18f * dwellAmount;
        dripAmount = 0.08f + 0.14f * dwellAmount;
    }

    static void processBranch(SpringBranch& branch, float input)
    {
        auto dispersed = branch.inputAllpassA.process(input);
        dispersed = branch.inputAllpassB.process(dispersed);
        dispersed = branch.inputAllpassC.process(dispersed);
        const auto delayed = branch.delay.process(dispersed);
        branch.lastOutput = branch.damping.process(delayed);
    }

    std::array<SpringBranch, kBranchCount> branches{};
    fxdsp::DcBlocker inputDcBlocker;
    fxdsp::OnePoleLowpass inputBodyFilter;
    fxdsp::OnePoleLowpass exciterFollower;
    fxdsp::OnePoleLowpass dripEnvelope;
    fxdsp::StateVariableBandPass dripFilter;
    fxdsp::OnePoleLowpass postToneLeft;
    fxdsp::OnePoleLowpass postToneRight;
    float dwellAmount = 0.44f;
    float toneAmount = 0.38f;
    float mixAmount = 0.34f;
    float feedbackAmount = 0.58f;
    float wetLevel = 0.82f;
    float inputDrive = 1.0f;
    float inputBodyReject = 0.56f;
    float dripAmount = 0.14f;
    bool ready = false;
};
}

Patch* FXPATCH_EFFECT_FACTORY_NAME()
{
    static SpringReverbEffect effect;
    return &effect;
}
