# Models

All run on this computer with ONNX Runtime Web (renderer/vendor/ort); nothing is uploaded.
Weights are stored as 16-bit floats to halve their size; each is turned back into 32-bit when the
model loads, so results and speed are the same as the original.

## isnet.onnx — subject / background (Remove Background, Select Subject, Sky Replacement helper)
IS-Net "general use" (Dichotomous Image Segmentation), 1024 × 1024 input, 91 MB.
Xuebin Qin, Hang Dai, Xiaobin Hu, Deng-Ping Fan, Ling Shao, Luc Van Gool, "Highly Accurate
Dichotomous Image Segmentation", ECCV 2022. https://github.com/xuebinqin/DIS — Apache License 2.0.
ONNX export as distributed by rembg (https://github.com/danielgatis/rembg, MIT).

## inpaint.onnx — Remove Object brush, Content-Aware Fill (AI)
MI-GAN, 512 × 512, 13 MB. Input: 4 channels = [known − 0.5, image × known] with the image in −1…1
and known = 1 outside the hole; output: the filled image in −1…1.
Andranik Sargsyan, Shant Navasardyan, Xingqian Xu, Humphrey Shi, "MI-GAN: A Simple Baseline for
Image Inpainting on Mobile Devices", ICCV 2023. https://github.com/Picsart-AI-Research/MI-GAN — MIT License.
Converted from the TorchScript release used by IOPaint (https://github.com/Sanster/models).

## upscale4x.onnx — Image › Upscale
Real-ESRGAN "realesr-general-x4v3" (SRVGGNetCompact), 4× with any input size, 2.4 MB.
Xintao Wang, Liangbin Xie, Chao Dong, Ying Shan, "Real-ESRGAN: Training Real-World Blind
Super-Resolution with Pure Synthetic Data", ICCVW 2021. https://github.com/xinntao/Real-ESRGAN —
BSD 3-Clause License.
