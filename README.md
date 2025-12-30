# Ragtag Downloader 🚀

Ragtag Downloader fits seamlessly into your workflow for archiving content from [archive.ragtag.moe](https://archive.ragtag.moe). Built with Electron, it provides a powerful yet user-friendly interface to download videos, thumbnails, metadata, and subtitles with advanced controls.

## ✨ Key Features

-   **Parallel Downloading**: Limit how many videos you want to download at the same time.
-   **Speed Limiting**: Control the total download speed in MB/s to prevent network congestion.
-   **Global Speed Monitoring**: Real-time display of the combined download speed of all active tasks.
-   **Automated Organization**: Automatically creates subdirectories based on channel names or IDs.
-   **Smart Conflict Handling**: Automatically checks if a file already exists and skips it if the sizes match.
-   **Disk Space Check**: Alerts you if there isn't enough storage space before starting the download.
-   **Metadata & Subtitles**: Automatically grabs associated files like `.webp` thumbnails, `.info.json` metadata, and `.srv3` subtitles.
-   **GUI & CLI Support**: Use the intuitive Electron interface or the lightweight CLI.

## 🛠️ Getting Started

### Prerequisites

-   [Node.js](https://nodejs.org/) (v16 or higher)
-   npm (comes with Node.js)

### Installation

1.  Clone the repository:
    ```bash
    git clone https://github.com/yourusername/RagtagDownloader.git
    cd RagtagDownloader
    ```

2.  Install dependencies:
    ```bash
    npm install
    ```

### Running the Application

#### GUI Mode (Electron)
The easiest way to use the downloader:
```bash
npm start
```

#### CLI Mode
For automated tasks or lightweight usage:
```bash
npm run cli -- --help
```

## ⚙️ How it Works

1.  **Scanning**: The app scans the target channel URL/ID to build a list of all available videos and their sizes.
2.  **Confirmation**: It presents you with a summary of the total size and available disk space.
3.  **Throttled Download**: Once confirmed, it uses a **Worker Pool** pattern to manage concurrency and a **Token Bucket** algorithm to strictly enforce the download speed limit.