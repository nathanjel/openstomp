#include "../source/Patch.h"
#include "HostEffectMetadata.h"

#include <mpg123.h>

#include <algorithm>
#include <array>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <iostream>
#include <optional>
#include <span>
#include <sstream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

namespace
{
struct WavData
{
    uint32_t sampleRate = 0;
    uint16_t channels = 0;
    std::vector<float> samples;
};

struct Options
{
    std::string inputPath;
    std::string outputPath;
    int blockSize = 256;
    int repeatCount = 1;
    bool listPresets = false;
    bool timing = false;
    std::optional<std::string> presetName;
    std::optional<float> tapBpm;
    std::array<std::optional<float>, endless::kParams> params;
};

struct PerformanceStats
{
    double totalSeconds = 0.0;
    double worstBlockSeconds = 0.0;
    size_t blockCount = 0;
};

bool readExact(std::istream& input, void* destination, std::streamsize size)
{
    input.read(static_cast<char*>(destination), size);
    return input.good();
}

template <typename T> T readLittleEndian(std::istream& input)
{
    T value{};
    if (!readExact(input, &value, sizeof(T)))
    {
        throw std::runtime_error("Unexpected end of file.");
    }
    return value;
}

void writeLittleEndian(std::ostream& output, auto value)
{
    output.write(reinterpret_cast<const char*>(&value), sizeof(value));
}

std::string readChunkId(std::istream& input)
{
    char id[4];
    if (!readExact(input, id, sizeof(id)))
    {
        return {};
    }
    return std::string(id, sizeof(id));
}

void skipChunkPadding(std::istream& input, uint32_t chunkSize)
{
    if ((chunkSize & 1u) != 0u)
    {
        input.ignore(1);
    }
}

WavData readWavFile(const std::string& path)
{
    std::ifstream input(path, std::ios::binary);
    if (!input)
    {
        throw std::runtime_error("Failed to open input WAV: " + path);
    }

    char riff[4];
    char wave[4];
    if (!readExact(input, riff, sizeof(riff)) || std::strncmp(riff, "RIFF", 4) != 0)
    {
        throw std::runtime_error("Input is not a RIFF file.");
    }

    (void)readLittleEndian<uint32_t>(input);
    if (!readExact(input, wave, sizeof(wave)) || std::strncmp(wave, "WAVE", 4) != 0)
    {
        throw std::runtime_error("Input is not a WAVE file.");
    }

    uint16_t audioFormat = 0;
    uint16_t channelCount = 0;
    uint32_t sampleRate = 0;
    uint16_t bitsPerSample = 0;
    std::vector<std::byte> dataBytes;

    while (input)
    {
        auto chunkId = readChunkId(input);
        if (chunkId.empty())
        {
            break;
        }

        auto chunkSize = readLittleEndian<uint32_t>(input);

        if (chunkId == "fmt ")
        {
            audioFormat = readLittleEndian<uint16_t>(input);
            channelCount = readLittleEndian<uint16_t>(input);
            sampleRate = readLittleEndian<uint32_t>(input);
            (void)readLittleEndian<uint32_t>(input);
            (void)readLittleEndian<uint16_t>(input);
            bitsPerSample = readLittleEndian<uint16_t>(input);

            auto remainingBytes = static_cast<int>(chunkSize) - 16;
            if (remainingBytes > 0)
            {
                input.ignore(remainingBytes);
            }
        }
        else if (chunkId == "data")
        {
            dataBytes.resize(chunkSize);
            if (!readExact(input, dataBytes.data(), static_cast<std::streamsize>(chunkSize)))
            {
                throw std::runtime_error("Failed to read WAV sample data.");
            }
        }
        else
        {
            input.ignore(chunkSize);
        }

        skipChunkPadding(input, chunkSize);
    }

    if (sampleRate == 0 || channelCount == 0 || bitsPerSample == 0 || dataBytes.empty())
    {
        throw std::runtime_error("Input WAV is missing required fmt/data chunks.");
    }

    if (audioFormat != 1 && audioFormat != 3)
    {
        throw std::runtime_error("Only PCM16 and float32 WAV files are supported.");
    }

    WavData wavData;
    wavData.sampleRate = sampleRate;
    wavData.channels = channelCount;

    if (audioFormat == 1 && bitsPerSample == 16)
    {
        auto sampleCount = dataBytes.size() / sizeof(int16_t);
        wavData.samples.resize(sampleCount);
        auto rawSamples = reinterpret_cast<const int16_t*>(dataBytes.data());
        for (size_t idx = 0; idx < sampleCount; ++idx)
        {
            wavData.samples[idx] = static_cast<float>(rawSamples[idx]) / 32768.0f;
        }
    }
    else if (audioFormat == 3 && bitsPerSample == 32)
    {
        auto sampleCount = dataBytes.size() / sizeof(float);
        wavData.samples.resize(sampleCount);
        std::memcpy(wavData.samples.data(), dataBytes.data(), dataBytes.size());
    }
    else
    {
        throw std::runtime_error("Unsupported WAV encoding. Use PCM16 or float32.");
    }

    return wavData;
}

std::string toLower(std::string value)
{
    std::transform(value.begin(), value.end(), value.begin(), [](unsigned char character) {
        return static_cast<char>(std::tolower(character));
    });
    return value;
}

bool hasFileExtension(std::string_view path, std::string_view extension)
{
    if (path.size() < extension.size())
    {
        return false;
    }

    return toLower(std::string(path.substr(path.size() - extension.size()))) == extension;
}

WavData readMp3File(const std::string& path)
{
    auto initResult = mpg123_init();
    if (initResult != MPG123_OK)
    {
        throw std::runtime_error("Failed to initialize mpg123.");
    }

    mpg123_handle* handle = nullptr;

    try
    {
        int errorCode = MPG123_OK;
        handle = mpg123_new(nullptr, &errorCode);
        if (handle == nullptr)
        {
            throw std::runtime_error("Failed to create mpg123 handle.");
        }

        if (mpg123_open(handle, path.c_str()) != MPG123_OK)
        {
            throw std::runtime_error("Failed to open input MP3: " + path);
        }

        long rate = 0;
        int channels = 0;
        int encoding = 0;
        if (mpg123_getformat(handle, &rate, &channels, &encoding) != MPG123_OK)
        {
            throw std::runtime_error("Failed to query MP3 format.");
        }

        if (channels != 1 && channels != 2)
        {
            throw std::runtime_error("Only mono and stereo MP3 files are supported.");
        }

        auto getBytesPerSample = [](int sampleEncoding) {
            switch (sampleEncoding)
            {
            case MPG123_ENC_SIGNED_16:
            case MPG123_ENC_UNSIGNED_16:
                return sizeof(int16_t);
            case MPG123_ENC_SIGNED_32:
            case MPG123_ENC_UNSIGNED_32:
            case MPG123_ENC_FLOAT_32:
                return sizeof(float);
            default:
                throw std::runtime_error("Unsupported MP3 decoder output encoding.");
            }
        };

        auto bytesPerSample = getBytesPerSample(encoding);

        std::vector<unsigned char> decodedBytes;
        decodedBytes.reserve(256 * 1024);
        std::vector<unsigned char> chunkBuffer(mpg123_outblock(handle));

        while (true)
        {
            size_t bytesRead = 0;
            auto readResult = mpg123_read(handle, chunkBuffer.data(), chunkBuffer.size(), &bytesRead);

            if (bytesRead > 0)
            {
                decodedBytes.insert(decodedBytes.end(), chunkBuffer.begin(), chunkBuffer.begin() + static_cast<long>(bytesRead));
            }

            if (readResult == MPG123_DONE)
            {
                break;
            }

            if (readResult != MPG123_OK && readResult != MPG123_NEW_FORMAT)
            {
                throw std::runtime_error("Failed while decoding MP3 audio.");
            }

            if (readResult == MPG123_NEW_FORMAT)
            {
                if (mpg123_getformat(handle, &rate, &channels, &encoding) != MPG123_OK)
                {
                    throw std::runtime_error("Failed to refresh MP3 format after format change.");
                }
                bytesPerSample = getBytesPerSample(encoding);
            }
        }

        WavData audioData;
        audioData.sampleRate = static_cast<uint32_t>(rate);
        audioData.channels = static_cast<uint16_t>(channels);

        auto sampleCount = decodedBytes.size() / bytesPerSample;
        audioData.samples.resize(sampleCount);

        switch (encoding)
        {
        case MPG123_ENC_SIGNED_16:
        {
            auto* rawSamples = reinterpret_cast<const int16_t*>(decodedBytes.data());
            for (size_t idx = 0; idx < sampleCount; ++idx)
            {
                audioData.samples[idx] = static_cast<float>(rawSamples[idx]) / 32768.0f;
            }
            break;
        }
        case MPG123_ENC_UNSIGNED_16:
        {
            auto* rawSamples = reinterpret_cast<const uint16_t*>(decodedBytes.data());
            for (size_t idx = 0; idx < sampleCount; ++idx)
            {
                audioData.samples[idx] = (static_cast<float>(rawSamples[idx]) - 32768.0f) / 32768.0f;
            }
            break;
        }
        case MPG123_ENC_SIGNED_32:
        {
            auto* rawSamples = reinterpret_cast<const int32_t*>(decodedBytes.data());
            for (size_t idx = 0; idx < sampleCount; ++idx)
            {
                audioData.samples[idx] = static_cast<float>(rawSamples[idx]) / 2147483648.0f;
            }
            break;
        }
        case MPG123_ENC_UNSIGNED_32:
        {
            auto* rawSamples = reinterpret_cast<const uint32_t*>(decodedBytes.data());
            for (size_t idx = 0; idx < sampleCount; ++idx)
            {
                audioData.samples[idx] =
                  (static_cast<double>(rawSamples[idx]) - 2147483648.0) / 2147483648.0;
            }
            break;
        }
        case MPG123_ENC_FLOAT_32:
        {
            auto* rawSamples = reinterpret_cast<const float*>(decodedBytes.data());
            std::copy(rawSamples, rawSamples + static_cast<long>(sampleCount), audioData.samples.begin());
            break;
        }
        default:
            break;
        }

        mpg123_close(handle);
        mpg123_delete(handle);
        mpg123_exit();
        return audioData;
    }
    catch (...)
    {
        if (handle != nullptr)
        {
            mpg123_close(handle);
            mpg123_delete(handle);
        }
        mpg123_exit();
        throw;
    }
}

WavData readAudioFile(const std::string& path)
{
    if (hasFileExtension(path, ".wav"))
    {
        return readWavFile(path);
    }

    if (hasFileExtension(path, ".mp3"))
    {
        return readMp3File(path);
    }

    throw std::runtime_error("Unsupported input format. Use .wav or .mp3.");
}

void writeFloatWavFile(const std::string& path, const WavData& wavData)
{
    std::ofstream output(path, std::ios::binary);
    if (!output)
    {
        throw std::runtime_error("Failed to open output WAV: " + path);
    }

    constexpr uint16_t kAudioFormatFloat = 3;
    constexpr uint16_t kBitsPerSample = 32;
    auto byteRate = wavData.sampleRate * wavData.channels * (kBitsPerSample / 8);
    auto blockAlign = static_cast<uint16_t>(wavData.channels * (kBitsPerSample / 8));
    auto dataSize = static_cast<uint32_t>(wavData.samples.size() * sizeof(float));
    auto riffSize = 4u + (8u + 16u) + (8u + dataSize);

    output.write("RIFF", 4);
    writeLittleEndian(output, riffSize);
    output.write("WAVE", 4);

    output.write("fmt ", 4);
    writeLittleEndian(output, static_cast<uint32_t>(16));
    writeLittleEndian(output, static_cast<uint16_t>(kAudioFormatFloat));
    writeLittleEndian(output, wavData.channels);
    writeLittleEndian(output, wavData.sampleRate);
    writeLittleEndian(output, byteRate);
    writeLittleEndian(output, blockAlign);
    writeLittleEndian(output, static_cast<uint16_t>(kBitsPerSample));

    output.write("data", 4);
    writeLittleEndian(output, dataSize);
    output.write(reinterpret_cast<const char*>(wavData.samples.data()), static_cast<std::streamsize>(dataSize));
}

void printUsage(const char* executable)
{
    std::cerr << "Usage: " << executable
              << " [--list-presets] [--preset name] --input <file.{wav,mp3}> --output <file.wav>"
                 " [--param idx=value] [--tap-bpm value] [--block-size samples]"
                 " [--repeat count] [--timing]\n";
}

std::pair<int, float> parseParamAssignment(const std::string& assignment)
{
    auto separator = assignment.find('=');
    if (separator == std::string::npos)
    {
        throw std::runtime_error("Parameter assignment must look like idx=value.");
    }

    auto idx = std::stoi(assignment.substr(0, separator));
    auto value = std::stof(assignment.substr(separator + 1));
    return { idx, value };
}

Options parseOptions(int argc, char** argv)
{
    Options options;

    for (int idx = 1; idx < argc; ++idx)
    {
        auto argument = std::string(argv[idx]);

        if (argument == "--input" && idx + 1 < argc)
        {
            options.inputPath = argv[++idx];
        }
        else if (argument == "--output" && idx + 1 < argc)
        {
            options.outputPath = argv[++idx];
        }
        else if (argument == "--tap-bpm" && idx + 1 < argc)
        {
            options.tapBpm = std::stof(argv[++idx]);
        }
        else if (argument == "--block-size" && idx + 1 < argc)
        {
            options.blockSize = std::stoi(argv[++idx]);
        }
        else if (argument == "--list-presets")
        {
            options.listPresets = true;
        }
        else if (argument == "--timing")
        {
            options.timing = true;
        }
        else if (argument == "--preset" && idx + 1 < argc)
        {
            options.presetName = std::string(argv[++idx]);
        }
        else if (argument == "--repeat" && idx + 1 < argc)
        {
            options.repeatCount = std::stoi(argv[++idx]);
        }
        else if (argument == "--param" && idx + 1 < argc)
        {
            auto [paramIdx, value] = parseParamAssignment(argv[++idx]);
            if (paramIdx < 0 || paramIdx >= endless::kParams)
            {
                throw std::runtime_error("Parameter index out of range.");
            }
            options.params[paramIdx] = value;
        }
        else
        {
            throw std::runtime_error("Unknown argument: " + argument);
        }
    }

    if (!options.listPresets && (options.inputPath.empty() || options.outputPath.empty()))
    {
        throw std::runtime_error("Both --input and --output are required unless --list-presets is used.");
    }

    if (options.blockSize <= 0)
    {
        throw std::runtime_error("Block size must be positive.");
    }

    if (options.repeatCount <= 0)
    {
        throw std::runtime_error("Repeat count must be positive.");
    }

    return options;
}

void ensureStereo(WavData& wavData)
{
    if (wavData.channels == 1)
    {
        std::vector<float> stereoSamples;
        stereoSamples.reserve(wavData.samples.size() * 2);
        for (auto sample : wavData.samples)
        {
            stereoSamples.push_back(sample);
            stereoSamples.push_back(sample);
        }
        wavData.samples = std::move(stereoSamples);
        wavData.channels = 2;
    }

    if (wavData.channels != 2)
    {
        throw std::runtime_error("Only mono and stereo audio files are supported.");
    }
}

void resampleToPatchRate(WavData& wavData)
{
    if (wavData.sampleRate == Patch::kSampleRate)
    {
        return;
    }

    auto sourceFrames = wavData.samples.size() / wavData.channels;
    if (sourceFrames == 0)
    {
        wavData.sampleRate = Patch::kSampleRate;
        return;
    }

    auto targetFrames = static_cast<size_t>(std::llround(
      (static_cast<double>(sourceFrames) * static_cast<double>(Patch::kSampleRate)) / wavData.sampleRate));
    targetFrames = std::max<size_t>(targetFrames, 1);

    std::vector<float> resampledSamples(targetFrames * wavData.channels);
    auto sourceStep = static_cast<double>(wavData.sampleRate) / static_cast<double>(Patch::kSampleRate);

    for (size_t targetFrame = 0; targetFrame < targetFrames; ++targetFrame)
    {
        auto sourcePosition = sourceStep * static_cast<double>(targetFrame);
        auto sourceIndex = static_cast<size_t>(sourcePosition);
        if (sourceIndex >= sourceFrames)
        {
            sourceIndex = sourceFrames - 1;
        }

        auto nextIndex = std::min(sourceIndex + 1, sourceFrames - 1);
        auto fraction = static_cast<float>(sourcePosition - static_cast<double>(sourceIndex));

        for (size_t channel = 0; channel < wavData.channels; ++channel)
        {
            auto sourceBase = sourceIndex * wavData.channels + channel;
            auto nextBase = nextIndex * wavData.channels + channel;
            resampledSamples[targetFrame * wavData.channels + channel] =
              wavData.samples[sourceBase] +
              (wavData.samples[nextBase] - wavData.samples[sourceBase]) * fraction;
        }
    }

    wavData.samples = std::move(resampledSamples);
    wavData.sampleRate = Patch::kSampleRate;
}

void normalizeForPatch(WavData& wavData)
{
    ensureStereo(wavData);
    resampleToPatchRate(wavData);
}

const HostEffectPreset* findPresetByName(const HostEffectMetadata& metadata, std::string_view presetName)
{
    for (const auto& preset : metadata.presets)
    {
        if (preset.name == presetName)
        {
            return &preset;
        }
    }

    return nullptr;
}

void printPresetCatalog(Patch& patch, const HostEffectMetadata& metadata)
{
    std::cout << "Effect: " << metadata.effectName << '\n';
    if (!metadata.buildVariant.empty())
    {
        std::cout << "Build variant: " << metadata.buildVariant << '\n';
    }
    std::cout << "Parameters:\n";
    for (int paramIdx = 0; paramIdx < endless::kParams; ++paramIdx)
    {
        const auto& parameter = metadata.parameters[paramIdx];
        auto runtimeMetadata = patch.getParameterMetadata(paramIdx);
        std::cout << "  " << paramIdx << ": " << parameter.name << " | " << parameter.description
                  << " | min=" << runtimeMetadata.minValue << " max=" << runtimeMetadata.maxValue
                  << " default=" << runtimeMetadata.defaultValue << '\n';
    }

    std::cout << "Presets:\n";
    for (const auto& preset : metadata.presets)
    {
        std::cout << "  " << preset.name << ": " << preset.description;
        if (preset.tapBpm.has_value())
        {
            std::cout << " | tap=" << *preset.tapBpm << " BPM";
        }
        std::cout << '\n';
        for (int paramIdx = 0; paramIdx < endless::kParams; ++paramIdx)
        {
            if (preset.params[paramIdx].has_value())
            {
                std::cout << "    param " << paramIdx << " = " << *preset.params[paramIdx] << '\n';
            }
        }
    }

    if (!metadata.compiledAssets.empty())
    {
        std::cout << "Compiled assets:\n";
        for (const auto& asset : metadata.compiledAssets)
        {
            std::cout << "  " << asset.category << ": " << asset.label;
            if (!asset.id.empty())
            {
                std::cout << " | id=" << asset.id;
            }
            if (!asset.sourcePath.empty())
            {
                std::cout << " | source=" << asset.sourcePath;
            }
            if (asset.sampleCount > 0)
            {
                std::cout << " | samples=" << asset.sampleCount;
            }
            std::cout << '\n';
        }
    }
}

void applyPreset(const HostEffectPreset& preset, Options& options)
{
    if (!options.tapBpm.has_value() && preset.tapBpm.has_value())
    {
        options.tapBpm = preset.tapBpm;
    }

    for (int paramIdx = 0; paramIdx < endless::kParams; ++paramIdx)
    {
        if (!options.params[paramIdx].has_value() && preset.params[paramIdx].has_value())
        {
            options.params[paramIdx] = preset.params[paramIdx];
        }
    }
}

void primeTapTempo(Patch& patch, float bpm, int blockSize)
{
    auto clampedBpm = std::clamp(bpm, 30.0f, 300.0f);
    auto intervalSamples = static_cast<int>(std::round((60.0f / clampedBpm) * Patch::kSampleRate));

    std::vector<float> silenceLeft(static_cast<size_t>(blockSize), 0.0f);
    std::vector<float> silenceRight(static_cast<size_t>(blockSize), 0.0f);

    patch.handleAction(static_cast<int>(endless::ActionId::kLeftFootSwitchPress));

    while (intervalSamples > 0)
    {
        auto samplesThisBlock = std::min(blockSize, intervalSamples);
        patch.processAudio(std::span<float>(silenceLeft.data(), static_cast<size_t>(samplesThisBlock)),
                           std::span<float>(silenceRight.data(), static_cast<size_t>(samplesThisBlock)));
        intervalSamples -= samplesThisBlock;
    }

    patch.handleAction(static_cast<int>(endless::ActionId::kLeftFootSwitchPress));
}

void printTimingReport(const PerformanceStats& stats,
                       size_t frameCount,
                       int repeatCount,
                       int blockSize,
                       uint32_t sampleRate)
{
    auto audioSeconds = static_cast<double>(frameCount) / static_cast<double>(sampleRate);
    auto processedSeconds = audioSeconds * static_cast<double>(repeatCount);
    auto realtimeFactor = processedSeconds / stats.totalSeconds;
    auto averageBlockSeconds = stats.totalSeconds / static_cast<double>(stats.blockCount);
    auto blockAudioSeconds = static_cast<double>(blockSize) / static_cast<double>(sampleRate);

    std::cout << "Timing:\n";
    std::cout << "  runs: " << repeatCount << '\n';
    std::cout << "  audio seconds processed: " << processedSeconds << '\n';
    std::cout << "  wall time seconds: " << stats.totalSeconds << '\n';
    std::cout << "  realtime factor: " << realtimeFactor << "x\n";
    std::cout << "  average block time: " << averageBlockSeconds * 1'000'000.0 << " us\n";
    std::cout << "  worst block time: " << stats.worstBlockSeconds * 1'000'000.0 << " us\n";
    std::cout << "  worst block / realtime budget: "
              << (stats.worstBlockSeconds / blockAudioSeconds) * 100.0 << "%\n";
}
}

int main(int argc, char** argv)
{
    try
    {
        auto options = parseOptions(argc, argv);

        std::vector<float> workingBuffer(Patch::kWorkingBufferSize, 0.0f);
        auto* patch = Patch::getInstance();
        patch->init();
        patch->setWorkingBuffer(
          std::span<float, Patch::kWorkingBufferSize>(workingBuffer.data(), Patch::kWorkingBufferSize));

        const auto& hostMetadata = getHostEffectMetadata();

        if (options.presetName.has_value())
        {
            auto* preset = findPresetByName(hostMetadata, *options.presetName);
            if (preset == nullptr)
            {
                throw std::runtime_error("Unknown preset: " + *options.presetName);
            }
            applyPreset(*preset, options);
        }

        if (options.listPresets)
        {
            printPresetCatalog(*patch, hostMetadata);
            return 0;
        }

        auto wavData = readAudioFile(options.inputPath);
        normalizeForPatch(wavData);
        auto originalSamples = wavData.samples;

        auto frameCount = wavData.samples.size() / wavData.channels;
        std::vector<float> leftBuffer(static_cast<size_t>(options.blockSize), 0.0f);
        std::vector<float> rightBuffer(static_cast<size_t>(options.blockSize), 0.0f);
        PerformanceStats stats;

        for (int runIdx = 0; runIdx < options.repeatCount; ++runIdx)
        {
            wavData.samples = originalSamples;
            patch->init();
            patch->setWorkingBuffer(
              std::span<float, Patch::kWorkingBufferSize>(workingBuffer.data(), Patch::kWorkingBufferSize));

            for (int paramIdx = 0; paramIdx < endless::kParams; ++paramIdx)
            {
                if (options.params[paramIdx].has_value())
                {
                    patch->setParamValue(paramIdx, *options.params[paramIdx]);
                }
            }

            if (options.tapBpm.has_value())
            {
                primeTapTempo(*patch, *options.tapBpm, options.blockSize);
            }

            auto runStart = std::chrono::steady_clock::now();

            for (size_t frameOffset = 0; frameOffset < frameCount;
                 frameOffset += static_cast<size_t>(options.blockSize))
            {
                auto framesThisBlock =
                  std::min(static_cast<size_t>(options.blockSize), frameCount - frameOffset);

                for (size_t frameIdx = 0; frameIdx < framesThisBlock; ++frameIdx)
                {
                    auto sampleIdx = (frameOffset + frameIdx) * 2;
                    leftBuffer[frameIdx] = wavData.samples[sampleIdx];
                    rightBuffer[frameIdx] = wavData.samples[sampleIdx + 1];
                }

                auto blockStart = std::chrono::steady_clock::now();
                patch->processAudio(std::span<float>(leftBuffer.data(), framesThisBlock),
                                    std::span<float>(rightBuffer.data(), framesThisBlock));
                auto blockEnd = std::chrono::steady_clock::now();

                auto blockSeconds = std::chrono::duration<double>(blockEnd - blockStart).count();
                stats.worstBlockSeconds = std::max(stats.worstBlockSeconds, blockSeconds);
                ++stats.blockCount;

                for (size_t frameIdx = 0; frameIdx < framesThisBlock; ++frameIdx)
                {
                    auto sampleIdx = (frameOffset + frameIdx) * 2;
                    wavData.samples[sampleIdx] = leftBuffer[frameIdx];
                    wavData.samples[sampleIdx + 1] = rightBuffer[frameIdx];
                }
            }

            auto runEnd = std::chrono::steady_clock::now();
            stats.totalSeconds += std::chrono::duration<double>(runEnd - runStart).count();
        }

        writeFloatWavFile(options.outputPath, wavData);

        std::cout << "Processed " << frameCount << " frames at " << wavData.sampleRate << " Hz to "
                  << options.outputPath << '\n';
        if (options.timing || options.repeatCount > 1)
        {
            printTimingReport(stats,
                              frameCount,
                              options.repeatCount,
                              options.blockSize,
                              wavData.sampleRate);
        }
        return 0;
    }
    catch (const std::exception& error)
    {
        printUsage(argv[0]);
        std::cerr << error.what() << '\n';
        return 1;
    }
}
