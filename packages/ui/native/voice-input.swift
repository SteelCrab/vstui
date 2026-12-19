// A single dictation session. The only output is status and one final
// transcript. Audio buffers pass straight from the microphone to local Speech.
import AVFoundation
import Foundation
import Speech

private struct VoiceEvent: Encodable {
    let event: String
    let text: String?
    let code: Int?
}

func send(_ event: String, text: String? = nil, error: NSError? = nil) {
    let value = VoiceEvent(event: event, text: text, code: error?.code)
    guard var bytes = try? JSONEncoder().encode(value) else { exit(1) }
    bytes.append(10)
    FileHandle.standardOutput.write(bytes)
}

final class Dictation: NSObject, AVCaptureAudioDataOutputSampleBufferDelegate {
    private let recognizer: SFSpeechRecognizer
    private let request = SFSpeechAudioBufferRecognitionRequest()
    private let capture = AVCaptureSession()
    private let output = AVCaptureAudioDataOutput()
    private var task: SFSpeechRecognitionTask?
    private var capturing = false
    private var finishing = false
    private var completed = false

    init(_ recognizer: SFSpeechRecognizer) {
        self.recognizer = recognizer
        super.init()
        recognizer.queue = .main
        request.requiresOnDeviceRecognition = true
        request.shouldReportPartialResults = false
        request.taskHint = .dictation
    }

    func authorize() {
        guard recognizer.supportsOnDeviceRecognition else { return finish("unsupported") }
        SFSpeechRecognizer.requestAuthorization { status in
            DispatchQueue.main.async {
                guard status == .authorized else { return self.finish("speechPermission") }
                AVCaptureDevice.requestAccess(for: .audio) { granted in
                    DispatchQueue.main.async {
                        guard granted else { return self.finish("permission") }
                        self.start()
                    }
                }
            }
        }
    }

    private func start() {
        // Never fall back to recognition over a network.
        guard recognizer.supportsOnDeviceRecognition else { return finish("unsupported") }
        guard recognizer.isAvailable else { return finish("speech") }
        guard let device = AVCaptureDevice.default(for: .audio) else { return finish("device") }
        let input: AVCaptureDeviceInput
        do {
            input = try AVCaptureDeviceInput(device: device)
        } catch {
            return finish("device", error: error as NSError)
        }
        guard capture.canAddInput(input) else { return finish("device") }
        capture.addInput(input)
        guard capture.canAddOutput(output) else { return finish("device") }
        capture.addOutput(output)
        // Normalize multichannel and compressed device formats to mono PCM before recognition.
        output.audioSettings = [
            AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 16000, AVNumberOfChannelsKey: 1,
            AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false, AVLinearPCMIsNonInterleaved: false,
        ]
        output.setSampleBufferDelegate(self, queue: .main)
        NotificationCenter.default.addObserver(self, selector: #selector(captureFailed),
            name: AVCaptureSession.runtimeErrorNotification, object: capture)
        capture.startRunning()
        guard capture.isRunning else {
            // Let a queued runtime error supply the underlying error code first.
            DispatchQueue.main.async { self.finish("device") }
            return
        }
        capturing = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 6) {
            if self.capturing && self.task == nil { self.finish("device") }
        }
    }

    @objc private func captureFailed(_ notification: Notification) {
        let error = notification.userInfo?[AVCaptureSessionErrorKey] as? NSError
        DispatchQueue.main.async {
            if !self.finishing { self.finish("device", error: error) }
        }
    }

    private func recognize() {
        task = recognizer.recognitionTask(with: request) { result, error in
            if let result, result.isFinal {
                self.finish("transcript", text: result.bestTranscription.formattedString)
            } else if let error {
                self.finish("speech", error: error as NSError)
            }
        }
        send("recording")
        DispatchQueue.main.asyncAfter(deadline: .now() + 55) { self.stop() }
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput buffer: CMSampleBuffer, from connection: AVCaptureConnection) {
        guard capturing, CMSampleBufferIsValid(buffer), CMSampleBufferDataIsReady(buffer),
            CMSampleBufferGetNumSamples(buffer) > 0 else { return }
        // An active capture session may still have no usable audio input.
        if task == nil { recognize() }
        request.appendAudioSampleBuffer(buffer)
    }

    private func silence() {
        if capturing {
            capturing = false
            output.setSampleBufferDelegate(nil, queue: nil)
            capture.stopRunning()
        }
    }

    func stop() {
        guard capturing, !finishing else { return }
        finishing = true
        silence()
        send("finishing")
        request.endAudio()
        DispatchQueue.main.asyncAfter(deadline: .now() + 10) { self.finish("timeout") }
    }

    func finish(_ event: String, text: String? = nil, error: NSError? = nil) {
        guard !completed else { return }
        completed = true
        silence()
        if event != "transcript" { task?.cancel() }
        if event != "cancel" { send(event, text: text, error: error) }
        exit(0)
    }
}

// Running the helper without the explicit recording command cannot open the microphone.
guard CommandLine.arguments.count == 3, CommandLine.arguments[1] == "--record" else { exit(2) }
guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: CommandLine.arguments[2])) else {
    send("unsupported")
    exit(0)
}
let session = Dictation(recognizer)
FileHandle.standardInput.readabilityHandler = { handle in
    let command = handle.availableData.first
    DispatchQueue.main.async {
        if command == 83 { session.stop() } // S
        else { session.finish("cancel") } // EOF if the parent disappears
    }
}
session.authorize()
dispatchMain()
