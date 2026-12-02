
const API_BASE_URL =
    "https://385jru5lzk.execute-api.eu-west-1.amazonaws.com";

// حط هنا دومين CloudFront الخاص بصور النتائج بعد إنشائه.
// مثال: https://dxxxxxxxxxxxxx.cloudfront.net
const IMAGE_CLOUDFRONT_URL = "https://d1qufieaogib7b.cloudfront.net";

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10 MB
const POLLING_INTERVAL = 3000;
const MAX_POLL_ATTEMPTS = 100;

const imageInput = document.getElementById("imageInput");
const uploadArea = document.getElementById("uploadArea");
const filePreview = document.getElementById("filePreview");
const previewImage = document.getElementById("previewImage");
const fileNameElement = document.getElementById("fileName");
const fileSizeElement = document.getElementById("fileSize");
const removeFileButton = document.getElementById("removeFile");
const uploadButton = document.getElementById("uploadBtn");

const progressSection = document.getElementById("progressSection");
const progressText = document.getElementById("progressText");
const progressPercent = document.getElementById("progressPercent");
const progressBar = document.getElementById("progressBar");
const statusMessage = document.getElementById("statusMessage");

const resultsSection = document.getElementById("resultsSection");
const thumbnailImage = document.getElementById("thumbnailImage");
const watermarkedImage = document.getElementById("watermarkedImage");
const thumbnailLink = document.getElementById("thumbnailLink");
const watermarkedLink = document.getElementById("watermarkedLink");

let selectedFile = null;
let previewObjectUrl = null;
let isUploading = false;

// ------------------------------
// Helpers
// ------------------------------

function showMessage(message, type = "info") {
    statusMessage.textContent = message;
    statusMessage.classList.remove("hidden");

    statusMessage.style.color =
        type === "error" ? "#ff8c9c" :
        type === "success" ? "#36d399" :
        "#aabaff";
}

function hideMessage() {
    statusMessage.textContent = "";
    statusMessage.classList.add("hidden");
}

function updateProgress(percent, message) {
    const safePercent = Math.max(0, Math.min(100, percent));

    progressSection.classList.remove("hidden");
    progressBar.style.width = `${safePercent}%`;
    progressPercent.textContent = `${Math.round(safePercent)}%`;

    if (message) {
        progressText.textContent = message;
    }
}

function formatFileSize(bytes) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function getErrorMessage(data, fallback) {
    if (!data) return fallback;

    return (
        data.errorMessage ||
        data.message ||
        data.error ||
        data.detail ||
        fallback
    );
}

async function readJsonResponse(response) {
    const text = await response.text();

    if (!text) return {};

    try {
        return JSON.parse(text);
    } catch {
        throw new Error("The server returned an invalid response.");
    }
}

function sleep(milliseconds) {
    return new Promise(resolve => setTimeout(resolve, milliseconds));
}

function setBusy(busy) {
    isUploading = busy;
    uploadButton.disabled = busy || !selectedFile;
    removeFileButton.disabled = busy;
    imageInput.disabled = busy;
}

// ------------------------------
// File selection and preview
// ------------------------------

function selectFile(file) {
    if (!file) return;

    const allowedTypes = [
        "image/jpeg",
        "image/png",
        "image/webp"
    ];

    if (!allowedTypes.includes(file.type)) {
        showMessage(
            "Please select a JPG, PNG, or WEBP image.",
            "error"
        );
        return;
    }

    if (file.size > MAX_FILE_SIZE) {
        showMessage(
            "The maximum allowed image size is 10 MB.",
            "error"
        );
        return;
    }

    selectedFile = file;

    if (previewObjectUrl) {
        URL.revokeObjectURL(previewObjectUrl);
    }

    previewObjectUrl = URL.createObjectURL(file);

    previewImage.src = previewObjectUrl;
    fileNameElement.textContent = file.name;
    fileSizeElement.textContent = formatFileSize(file.size);

    filePreview.classList.remove("hidden");
    uploadButton.disabled = false;

    progressSection.classList.add("hidden");
    resultsSection.classList.add("hidden");

    hideMessage();
}

function clearSelectedFile() {
    if (previewObjectUrl) {
        URL.revokeObjectURL(previewObjectUrl);
        previewObjectUrl = null;
    }

    selectedFile = null;
    imageInput.value = "";
    previewImage.removeAttribute("src");

    filePreview.classList.add("hidden");
    uploadButton.disabled = true;

    progressSection.classList.add("hidden");
    resultsSection.classList.add("hidden");

    progressBar.style.width = "0%";
    progressPercent.textContent = "0%";

    hideMessage();
}

imageInput.addEventListener("change", event => {
    const file = event.target.files[0];
    selectFile(file);
});

removeFileButton.addEventListener("click", () => {
    if (isUploading) return;
    clearSelectedFile();
});

// ------------------------------
// Drag and drop
// ------------------------------

["dragenter", "dragover"].forEach(eventName => {
    uploadArea.addEventListener(eventName, event => {
        event.preventDefault();
        event.stopPropagation();
        uploadArea.classList.add("dragging");
    });
});

["dragleave", "drop"].forEach(eventName => {
    uploadArea.addEventListener(eventName, event => {
        event.preventDefault();
        event.stopPropagation();
        uploadArea.classList.remove("dragging");
    });
});

uploadArea.addEventListener("drop", event => {
    if (isUploading) return;

    const file = event.dataTransfer.files[0];
    selectFile(file);
});

// ------------------------------
// Step 1: Request upload URL
// ------------------------------

async function requestUploadUrl(file) {
    const response = await fetch(`${API_BASE_URL}/upload-url`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            fileName: file.name,
            contentType: file.type
        })
    });

    const data = await readJsonResponse(response);

    if (!response.ok) {
        throw new Error(
            getErrorMessage(data, "Could not generate the upload URL.")
        );
    }

    if (!data.uploadUrl || !data.objectKey) {
        throw new Error(
            "The upload API response is missing uploadUrl or objectKey."
        );
    }

    return data;
}

// ------------------------------
// Step 2: Upload image to S3
// ------------------------------

function uploadFileToS3(uploadUrl, file) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();

        xhr.open("PUT", uploadUrl, true);

        // These headers must match the headers signed by GenerateUploadURL.
        xhr.setRequestHeader("Content-Type", file.type);
        xhr.setRequestHeader(
            "x-amz-server-side-encryption",
            "AES256"
        );

        xhr.upload.addEventListener("progress", event => {
            if (event.lengthComputable) {
                const percent = Math.round(
                    (event.loaded / event.total) * 100
                );

                // Upload takes the first 35% of the displayed progress.
                updateProgress(
                    percent * 0.35,
                    "Uploading image to Amazon S3..."
                );
            }
        });

        xhr.onload = () => {
            if (xhr.status >= 200 && xhr.status < 300) {
                resolve();
            } else {
                reject(
                    new Error(
                        `S3 upload failed with HTTP status ${xhr.status}.`
                    )
                );
            }
        };

        xhr.onerror = () => {
            reject(
                new Error(
                    "Could not connect to S3. Check the S3 bucket CORS settings."
                )
            );
        };

        xhr.onabort = () => {
            reject(new Error("The upload was cancelled."));
        };

        xhr.send(file);
    });
}

// ------------------------------
// Step 3: Check processing status
// ------------------------------

async function getImageStatus(objectKey) {
    const url = new URL(`${API_BASE_URL}/images`);

    url.searchParams.set("objectKey", objectKey);

    const response = await fetch(url.toString(), {
        method: "GET"
    });

    const data = await readJsonResponse(response);

    // A not-found response can happen before the backend has
    // created the DynamoDB record. Keep polling in that case.
    if (response.status === 404) {
        return {
            status: "PROCESSING"
        };
    }

    if (!response.ok) {
        throw new Error(
            getErrorMessage(data, "Could not retrieve image status.")
        );
    }

    return data;
}

async function waitForProcessing(objectKey) {
    for (let attempt = 0; attempt < MAX_POLL_ATTEMPTS; attempt++) {
        const data = await getImageStatus(objectKey);

        const status = String(data.status || "").toUpperCase();

        if (
            status === "COMPLETED" ||
            status === "SUCCEEDED" ||
            status === "SUCCESS"
        ) {
            return data;
        }

        if (status === "FAILED") {
            throw new Error(
                getErrorMessage(data, "Image processing failed.")
            );
        }

        const progress = 35 + Math.min(
            60,
            ((attempt + 1) / MAX_POLL_ATTEMPTS) * 60
        );

        updateProgress(
            progress,
            "Image uploaded. Processing with AWS Lambda..."
        );

        await sleep(POLLING_INTERVAL);
    }

    throw new Error(
        "Image processing is taking longer than expected. Please check again shortly."
    );
}

// ------------------------------
// Step 4: Build CloudFront URLs
// ------------------------------

function buildCloudFrontUrl(key) {
    if (!key) {
        throw new Error("The processing response is missing an image key.");
    }

    if (
        !IMAGE_CLOUDFRONT_URL ||
        IMAGE_CLOUDFRONT_URL.includes("YOUR_IMAGE_CLOUDFRONT_DOMAIN")
    ) {
        throw new Error(
            "Processing completed, but the Image CloudFront domain has not been configured in script.js."
        );
    }

    const baseUrl = IMAGE_CLOUDFRONT_URL.replace(/\/+$/, "");

    const encodedKey = key
        .split("/")
        .map(part => encodeURIComponent(part))
        .join("/");

    return `${baseUrl}/${encodedKey}`;
}

function getResultUrl(data, urlField, keyField) {
    // Supports either direct URLs or S3 object keys from the API.
    if (data[urlField]) {
        return data[urlField];
    }

    if (data[keyField]) {
        return buildCloudFrontUrl(data[keyField]);
    }

    throw new Error(
        `The status API response is missing ${urlField} and ${keyField}.`
    );
}

// ------------------------------
// Step 5: Display processed images
// ------------------------------

function displayResults(data) {
    const thumbnailUrl = getResultUrl(
        data,
        "thumbnailUrl",
        "thumbnailKey"
    );

    const watermarkedUrl = getResultUrl(
        data,
        "watermarkedUrl",
        "watermarkedKey"
    );

    thumbnailImage.src = thumbnailUrl;
    thumbnailLink.href = thumbnailUrl;

    watermarkedImage.src = watermarkedUrl;
    watermarkedLink.href = watermarkedUrl;

    resultsSection.classList.remove("hidden");

    resultsSection.scrollIntoView({
        behavior: "smooth",
        block: "start"
    });
}

// ------------------------------
// Main upload button
// ------------------------------

uploadButton.addEventListener("click", async () => {
    if (!selectedFile || isUploading) return;

    const file = selectedFile;

    setBusy(true);
    resultsSection.classList.add("hidden");
    hideMessage();

    updateProgress(0, "Preparing your image...");

    try {
        // 1. Generate presigned URL.
        const uploadData = await requestUploadUrl(file);

        // 2. Upload original image to S3.
        await uploadFileToS3(uploadData.uploadUrl, file);

        updateProgress(
            35,
            "Upload complete. Starting image processing..."
        );

        // 3. Wait for Step Functions / Lambda workflow.
        const result = await waitForProcessing(uploadData.objectKey);

        // 4. Display processed images.
        updateProgress(100, "Image processing completed!");

        displayResults(result);

        showMessage(
            "Your image has been uploaded and processed successfully!",
            "success"
        );

    } catch (error) {
        console.error("ImageFlow error:", error);

        showMessage(
            error.message || "Something went wrong. Please try again.",
            "error"
        );

        progressText.textContent = "Processing stopped.";

    } finally {
        setBusy(false);
    }
});

// Initial state
uploadButton.disabled = true;
