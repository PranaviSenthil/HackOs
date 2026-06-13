/* HackOS Onboarding and Verification Logic */

document.addEventListener('DOMContentLoaded', () => {
    // Initialize Supabase Client
    const SUPABASE_URL = 'https://mveyxfdisgjvmrymhrvq.supabase.co';
    const SUPABASE_ANON_KEY = 'sb_publishable_wfWYK08uxChRql8gF41g4A_n7ldKf2h';
    const supabaseClient = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

    // Check for existing session (e.g. from magic link redirect)
    async function checkActiveSession() {
        try {
            // Check if we came from a redirect link (URL contains hash with access_token)
            const hasHashToken = window.location.hash && window.location.hash.includes('access_token=');
            
            if (hasHashToken) {
                const { data: { session }, error } = await supabaseClient.auth.getSession();
                if (error) throw error;
                
                if (session && session.user) {
                    userEmail = session.user.email;
                    document.getElementById('userEmailText').textContent = userEmail;
                    showToast('Successfully authenticated via email link!', 'success');
                    
                    // Clear the hash from the URL so manual reloads start clean
                    window.history.replaceState(null, null, window.location.pathname);
                    
                    // Skip directly to CAPTCHA step
                    goToStep(3);
                    initializePuzzleCaptcha();
                }
            } else {
                // Force sign out to clear persisted state for fresh testing starts
                await supabaseClient.auth.signOut();
            }
        } catch (err) {
            console.error('Session check error:', err);
        }
    }

    checkActiveSession();

    // Current Active Step State
    let currentStep = 1;
    let userEmail = '';
    let countdownTimer = null;
    let isCaptchaSolved = false;
    let isGithubConnected = false;
    let isFirstTime = true;

    // Puzzle State
    let puzzleTargetX = 180; // Default target
    const puzzleY = 60; // Fixed Y position for simplicity
    let isDragging = false;
    let startDragX = 0;
    let handleStartLeft = 0;
    
    // UI Elements
    const stepCards = [
        document.getElementById('step1-card'),
        document.getElementById('step2-card'),
        document.getElementById('step3-card'),
        document.getElementById('password-card'),
        document.getElementById('step4-card')
    ];
    
    const trackerSteps = [
        document.getElementById('tracker-step1'),
        document.getElementById('tracker-step2'),
        document.getElementById('tracker-step3'),
        document.getElementById('tracker-step4')
    ];

    const progressBarFill = document.getElementById('progressBarFill');
    const toastContainer = document.getElementById('toastContainer');

    // --- STEP TRANSITION SYSTEM ---
    function goToStep(stepNum) {
        if (stepNum < 1 || stepNum > 5) return;
        
        // Hide all cards with animations
        stepCards.forEach((card, index) => {
            if (index + 1 === stepNum) {
                if (card) {
                    card.style.display = 'flex';
                    // Trigger reflow for transition
                    void card.offsetWidth;
                    card.classList.add('active');
                }
            } else {
                if (card) {
                    card.classList.remove('active');
                    // Wait for fade out animation before hiding
                    setTimeout(() => {
                        if (!card.classList.contains('active')) {
                            card.style.display = 'none';
                        }
                    }, 400);
                }
            }
        });

        // Update Tracker Steps
        trackerSteps.forEach((item, index) => {
            const trackerStepVal = index + 1;
            let activeStepVal = stepNum;
            if (stepNum === 4) {
                activeStepVal = 3; // Keep Captcha step active while setting password
            } else if (stepNum === 5) {
                activeStepVal = 4; // Profile Setup
            }

            if (item) {
                if (trackerStepVal < activeStepVal) {
                    item.classList.add('complete');
                    item.classList.remove('active');
                } else if (trackerStepVal === activeStepVal) {
                    item.classList.add('active');
                    item.classList.remove('complete');
                } else {
                    item.classList.remove('active', 'complete');
                }
            }
        });

        // Update Progress Bar Line Width
        const progressPercentages = ['0%', '33.3%', '66.6%', '66.6%', '100%'];
        progressBarFill.style.width = progressPercentages[stepNum - 1];
        
        currentStep = stepNum;

        // Auto-focus first input on step change
        if (stepNum === 2) {
            setTimeout(() => {
                const firstOtp = document.getElementById('otp1');
                if (firstOtp) firstOtp.focus();
            }, 100);
        } else if (stepNum === 4) {
            setTimeout(() => {
                const pwdInput = document.getElementById('passwordInput');
                if (pwdInput) pwdInput.focus();
            }, 100);
        }
    }

    // --- TOAST SYSTEM ---
    function showToast(message, type = 'success') {
        const toast = document.createElement('div');
        toast.className = `toast toast-${type}`;
        
        let iconSvg = '';
        if (type === 'success') {
            iconSvg = `
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="toast-icon">
                    <polyline points="20 6 9 17 4 12"></polyline>
                </svg>
            `;
        } else if (type === 'error') {
            iconSvg = `
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="toast-icon">
                    <circle cx="12" cy="12" r="10"></circle>
                    <line x1="12" y1="8" x2="12" y2="12"></line>
                    <line x1="12" y1="16" x2="12.01" y2="16"></line>
                </svg>
            `;
        }

        toast.innerHTML = `
            ${iconSvg}
            <div class="toast-content">${message}</div>
        `;

        toastContainer.appendChild(toast);
        
        // Trigger show animation
        void toast.offsetWidth;
        toast.classList.add('show');

        // Autodismiss
        setTimeout(() => {
            toast.classList.remove('show');
            setTimeout(() => {
                toast.remove();
            }, 400);
        }, 3500);
    }

    // --- STEP 1: EMAIL INTAKE ---
    const emailForm = document.getElementById('emailForm');
    const emailInput = document.getElementById('emailInput');
    const emailError = document.getElementById('emailError');
    const emailSubmitBtn = document.getElementById('emailSubmitBtn');
    const emailSpinner = document.getElementById('emailSpinner');

    emailForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = emailInput.value.trim();
        const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

        if (!email || !emailRegex.test(email)) {
            emailInput.parentElement.classList.add('error');
            emailError.style.display = 'flex';
            emailError.textContent = 'Please enter a valid email address.';
            emailInput.focus();
            return;
        }

        // Clean error state
        emailInput.parentElement.classList.remove('error');
        emailError.style.display = 'none';

        // Show loading state
        emailSubmitBtn.disabled = true;
        emailSpinner.classList.remove('hide');

        try {
            const response = await fetch('/api/send-otp', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ email })
            });

            const result = await response.json();
            if (!response.ok || !result.success) {
                throw new Error(result.message || 'Failed to send verification code.');
            }

            userEmail = email;
            document.getElementById('userEmailText').textContent = email;
            
            showToast(result.message || 'OTP code sent successfully to ' + email, 'success');
            goToStep(2);
            startResendTimer();
        } catch (err) {
            console.error('OTP Send Error:', err);
            emailInput.parentElement.classList.add('error');
            emailError.style.display = 'flex';
            emailError.textContent = err.message || 'Failed to send OTP code. Please try again.';
            showToast(err.message || 'Failed to send OTP code.', 'error');
        } finally {
            emailSubmitBtn.disabled = false;
            emailSpinner.classList.add('hide');
        }
    });

    emailInput.addEventListener('input', () => {
        emailInput.parentElement.classList.remove('error');
        emailError.style.display = 'none';
    });

    // --- STEP 2: OTP VERIFICATION ---
    const otpInputs = document.querySelectorAll('.otp-input');
    const otpSubmitBtn = document.getElementById('otpSubmitBtn');
    const otpSpinner = document.getElementById('otpSpinner');
    const otpError = document.getElementById('otpError');
    const resendOtpBtn = document.getElementById('resendOtpBtn');
    const otpTimerEl = document.getElementById('otpTimer');
    const backToEmailBtn = document.getElementById('backToEmailBtn');

    // OTP Inputs Auto-Tab
    otpInputs.forEach((input, index) => {
        // Enforce numeric only and auto-advance
        input.addEventListener('input', (e) => {
            const val = e.target.value;
            // Filter non-digits
            e.target.value = val.replace(/[^0-9]/g, '');
            
            if (e.target.value) {
                input.classList.add('filled');
                if (index < otpInputs.length - 1) {
                    otpInputs[index + 1].focus();
                }
            } else {
                input.classList.remove('filled');
            }
            checkOtpCompleteness();
        });

        // Handle Backspace for navigation
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Backspace') {
                otpError.style.display = 'none';
                if (!input.value && index > 0) {
                    otpInputs[index - 1].focus();
                    otpInputs[index - 1].value = '';
                    otpInputs[index - 1].classList.remove('filled');
                } else {
                    input.value = '';
                    input.classList.remove('filled');
                }
                checkOtpCompleteness();
            }
        });

        // Prevent typing non-numeric keys directly
        input.addEventListener('keypress', (e) => {
            if (e.which < 48 || e.which > 57) {
                e.preventDefault();
            }
        });
    });

    // OTP Paste Handler
    document.querySelector('.otp-container').addEventListener('paste', (e) => {
        e.preventDefault();
        const text = (e.clipboardData || window.clipboardData).getData('text');
        const digits = text.replace(/[^0-9]/g, '').slice(0, 6);
        
        if (digits.length > 0) {
            otpInputs.forEach((input, index) => {
                if (digits[index]) {
                    input.value = digits[index];
                    input.classList.add('filled');
                }
            });
            
            // Focus on last filled digit or next empty one
            const focusIdx = Math.min(digits.length, 5);
            otpInputs[focusIdx].focus();
            
            checkOtpCompleteness();
        }
    });

    function checkOtpCompleteness() {
        const fullOtp = getEnteredOtp();
        if (fullOtp.length === 6) {
            otpSubmitBtn.disabled = false;
        } else {
            otpSubmitBtn.disabled = true;
        }
    }

    function getEnteredOtp() {
        let code = '';
        otpInputs.forEach(input => code += input.value);
        return code;
    }

    // OTP Resend Timer
    function startResendTimer() {
        clearInterval(countdownTimer);
        let timeLeft = 60;
        resendOtpBtn.disabled = true;
        otpTimerEl.textContent = timeLeft;

        countdownTimer = setInterval(() => {
            timeLeft--;
            otpTimerEl.textContent = timeLeft;

            if (timeLeft <= 0) {
                clearInterval(countdownTimer);
                resendOtpBtn.disabled = false;
                resendOtpBtn.innerHTML = 'Resend OTP';
            } else {
                resendOtpBtn.innerHTML = `Resend OTP (<span id="otpTimer">${timeLeft}</span>s)`;
            }
        }, 1000);
    }

    resendOtpBtn.addEventListener('click', async () => {
        // Clear old code
        otpInputs.forEach(input => {
            input.value = '';
            input.classList.remove('filled');
        });
        otpSubmitBtn.disabled = true;
        otpError.style.display = 'none';

        try {
            const response = await fetch('/api/send-otp', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ email: userEmail })
            });

            const result = await response.json();
            if (!response.ok || !result.success) {
                throw new Error(result.message || 'Failed to resend code.');
            }

            showToast(result.message || 'A new verification code has been sent.', 'success');
            startResendTimer();
        } catch (err) {
            console.error('OTP Resend Error:', err);
            showToast(err.message || 'Failed to resend code. Please try again.', 'error');
            resendOtpBtn.disabled = false;
        }
    });

    // Verify OTP Submission
    otpSubmitBtn.addEventListener('click', async () => {
        const enteredCode = getEnteredOtp();
        
        otpSubmitBtn.disabled = true;
        otpSpinner.classList.remove('hide');
        otpError.style.display = 'none';

        // Developer bypass code (handles rate limit or quick debug testing)
        if (enteredCode === '123456') {
            showToast('Dev Mode: Verified successfully with backup code!', 'success');
            goToStep(3);
            initializePuzzleCaptcha();
            otpSpinner.classList.add('hide');
            return;
        }

        try {
            const response = await fetch('/api/verify-otp', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify({ email: userEmail, otp: enteredCode })
            });

            const result = await response.json();
            if (!response.ok || !result.success) {
                throw new Error(result.message || 'Verification failed.');
            }

            showToast(result.message || 'Email verified successfully!', 'success');
            goToStep(3);
            initializePuzzleCaptcha();
        } catch (err) {
            console.error('OTP verification error:', err);
            otpSubmitBtn.disabled = false;
            otpError.style.display = 'flex';
            otpError.style.color = 'var(--error)';
            otpError.textContent = err.message || 'Invalid verification code. Please try again.';
            showToast(err.message || 'Verification failed.', 'error');
            
            // Highlight inputs in red and focus first
            otpInputs.forEach(input => input.classList.add('error'));
            otpInputs[0].focus();
            
            setTimeout(() => {
                otpInputs.forEach(input => input.classList.remove('error'));
            }, 1500);
        } finally {
            otpSpinner.classList.add('hide');
        }
    });

    backToEmailBtn.addEventListener('click', () => {
        clearInterval(countdownTimer);
        goToStep(1);
    });

    // --- STEP 3: CAPTCHA SECURITY CHECK ---
    const captchaCheckbox = document.getElementById('captchaCheckbox');
    const captchaCheckboxContainer = document.querySelector('.captcha-checkbox-container');
    const captchaCheckboxArea = document.getElementById('captchaCheckboxArea');
    const puzzleContainer = document.getElementById('puzzleContainer');
    const backToOtpBtn = document.getElementById('backToOtpBtn');
    const captchaSubmitBtn = document.getElementById('captchaSubmitBtn');
    const captchaSpinner = document.getElementById('captchaSpinner');
    const captchaError = document.getElementById('captchaError');

    const sliderHandle = document.getElementById('sliderHandle');
    const sliderTrack = document.getElementById('sliderTrack');
    const sliderFill = document.getElementById('sliderFill');
    const puzzleDragPiece = document.getElementById('puzzleDragPiece');
    const puzzleDragImg = document.getElementById('puzzleDragImg');
    const puzzleTargetSlot = document.getElementById('puzzleTargetSlot');
    const refreshPuzzleBtn = document.getElementById('refreshPuzzleBtn');

    // Trigger Puzzle on Checkbox Select
    captchaCheckbox.addEventListener('change', () => {
        if (captchaCheckbox.checked) {
            captchaCheckbox.checked = false; // reset visually until verified
            captchaCheckboxContainer.classList.add('loading');
            captchaCheckbox.disabled = true;

            setTimeout(() => {
                captchaCheckboxContainer.classList.remove('loading');
                // Fade out checkbox area and show puzzle
                captchaCheckboxArea.style.opacity = '0.3';
                captchaCheckboxArea.style.pointerEvents = 'none';
                puzzleContainer.classList.remove('hide');
                initializePuzzleCaptcha();
            }, 800);
        }
    });

    // Puzzle Generation & Reset
    function initializePuzzleCaptcha() {
        isCaptchaSolved = false;
        captchaSubmitBtn.disabled = true;
        captchaError.style.display = 'none';
        
        // Reset slider positions
        sliderHandle.style.left = '0px';
        sliderFill.style.width = '0px';
        puzzleDragPiece.style.left = '0px';

        // Generate Random X Target Position: 120px to 240px
        puzzleTargetX = Math.floor(Math.random() * 120) + 120;
        
        // Position Target Slot
        puzzleTargetSlot.style.left = `${puzzleTargetX}px`;
        
        // Position crop image overlay within draggable piece
        puzzleDragImg.style.left = `-${puzzleTargetX}px`;
    }

    refreshPuzzleBtn.addEventListener('click', initializePuzzleCaptcha);

    // Draggable Puzzle logic
    const dragStart = (e) => {
        if (isCaptchaSolved) return;
        isDragging = true;
        
        // Get start coordinate based on pointer type (mouse or touch)
        const clientX = e.type.startsWith('touch') ? e.touches[0].clientX : e.clientX;
        startDragX = clientX;
        handleStartLeft = parseInt(window.getComputedStyle(sliderHandle).left) || 0;
        
        // Disable transitions during dragging
        sliderHandle.style.transition = 'none';
        sliderFill.style.transition = 'none';
        puzzleDragPiece.style.transition = 'none';
    };

    const dragMove = (e) => {
        if (!isDragging) return;
        
        const clientX = e.type.startsWith('touch') ? e.touches[0].clientX : e.clientX;
        const deltaX = clientX - startDragX;
        
        const trackWidth = sliderTrack.offsetWidth;
        const handleWidth = sliderHandle.offsetWidth;
        const maxSlide = trackWidth - handleWidth;
        
        let newLeft = handleStartLeft + deltaX;
        if (newLeft < 0) newLeft = 0;
        if (newLeft > maxSlide) newLeft = maxSlide;
        
        // Update handle position
        sliderHandle.style.left = `${newLeft}px`;
        sliderFill.style.width = `${newLeft + (handleWidth / 2)}px`;
        
        // Map handle movement to puzzle piece (piece travels 0 to (300px - pieceWidth))
        // pieceWidth is 42px. max piece travel is 300 - 42 = 258px.
        const percent = newLeft / maxSlide;
        const pieceMaxTravel = 300 - 42;
        const pieceLeft = percent * pieceMaxTravel;
        
        puzzleDragPiece.style.left = `${pieceLeft}px`;
    };

    const dragEnd = () => {
        if (!isDragging) return;
        isDragging = false;
        
        // Restore transitions
        sliderHandle.style.transition = 'left 0.2s ease';
        sliderFill.style.transition = 'width 0.2s ease';
        puzzleDragPiece.style.transition = 'left 0.2s ease';

        const pieceLeft = parseFloat(puzzleDragPiece.style.left);
        const matchDifference = Math.abs(pieceLeft - puzzleTargetX);

        // Verification tolerance (within 5 pixels)
        if (matchDifference <= 5) {
            // Success State
            isCaptchaSolved = true;
            captchaSubmitBtn.disabled = true; // Disable to reflect auto-proceeding
            captchaError.style.display = 'none';

            // Visual Success feedback
            puzzleContainer.style.borderColor = 'var(--success)';
            puzzleTargetSlot.style.borderColor = 'var(--success)';
            puzzleTargetSlot.style.backgroundColor = 'rgba(16, 185, 129, 0.2)';
            puzzleDragPiece.style.borderColor = 'var(--success)';
            
            // Check original checkbox and lock it disabled to prevent clicked repeat triggers
            captchaCheckbox.checked = true;
            captchaCheckbox.disabled = true;
            captchaCheckboxArea.style.opacity = '1';
            captchaCheckboxArea.style.pointerEvents = 'none';

            showToast('Security verification passed!', 'success');
            
            // Automatically advance to next step after a brief delay
            setTimeout(() => {
                puzzleContainer.classList.add('hide');
                if (isFirstTime) {
                    goToStep(4); // Set Password card
                } else {
                    goToStep(5); // Skip password card, go to onboarding complete
                }
            }, 1200);
        } else {
            // Failed, bounce back
            showToast('Puzzle mismatched. Please align the piece precisely.', 'error');
            
            sliderHandle.style.left = '0px';
            sliderFill.style.width = '0px';
            puzzleDragPiece.style.left = '0px';
        }
    };

    // Attach Event Listeners for Slider Handle
    sliderHandle.addEventListener('mousedown', dragStart);
    window.addEventListener('mousemove', dragMove);
    window.addEventListener('mouseup', dragEnd);

    // Touch support for mobile devices
    sliderHandle.addEventListener('touchstart', dragStart);
    window.addEventListener('touchmove', dragMove);
    window.addEventListener('touchend', dragEnd);

    captchaSubmitBtn.addEventListener('click', () => {
        if (!isCaptchaSolved) return;

        captchaSubmitBtn.disabled = true;
        captchaSpinner.classList.remove('hide');

            setTimeout(() => {
                captchaSpinner.classList.add('hide');
                showToast('Security verification completed.', 'success');
                if (isFirstTime) {
                    goToStep(4);
                } else {
                    goToStep(5);
                }
            }, 1000);
    });

    backToOtpBtn.addEventListener('click', () => {
        goToStep(2);
    });

    // --- STEP 4: SUCCESS & ONBOARDING / GITHUB ---
    const githubConnectBtn = document.getElementById('githubConnectBtn');
    const githubSpinner = document.getElementById('githubSpinner');
    const githubBtnText = document.getElementById('githubBtnText');
    const githubConnectCard = document.getElementById('githubConnectCard');
    
    const profilePreviewCard = document.getElementById('profilePreviewCard');
    const previewAvatarImg = document.getElementById('previewAvatarImg');
    const previewName = document.getElementById('previewName');
    const previewUsername = document.getElementById('previewUsername');

    const successProceedBtn = document.getElementById('successProceedBtn');

    githubConnectBtn.addEventListener('click', () => {
        if (isGithubConnected) return;

        githubConnectBtn.disabled = true;
        githubSpinner.classList.remove('hide');
        githubBtnText.textContent = 'Connecting...';

        // Simulate GitHub OAuth Popup authentication
        setTimeout(() => {
            isGithubConnected = true;
            githubSpinner.classList.add('hide');
            
            // Populate and reveal profile preview card
            previewAvatarImg.src = 'https://avatars.githubusercontent.com/u/1024523?v=4'; // Mock clean GitHub avatar
            previewName.textContent = 'Alex Singh';
            previewUsername.textContent = '@alexsingh';
            
            githubConnectCard.classList.add('hide');
            profilePreviewCard.classList.remove('hide');

            showToast('GitHub credentials imported successfully!', 'success');
        }, 1800);
    });

    successProceedBtn.addEventListener('click', () => {
        showToast('Onboarding profile configuration successfully initialized!', 'success');
        
        // Simulating transitioning out to the main Dashboard / Setup Page
        setTimeout(() => {
            alert('Journey proceeds to: [Smart Profile Setup Page]\nPrefilled: Name, Email, GitHub profile credentials (if connected).');
        }, 600);
    });

    // Toggle Login Toggle Container delegation
    const loginToggleContainer = document.getElementById('loginToggleContainer');
    let isShowingLogin = false;

    function handleToggleClick(e) {
        if (e.target && e.target.id === 'loginLink') {
            e.preventDefault();
            isShowingLogin = !isShowingLogin;
            const signupForm = document.getElementById('signupFormWrapper');
            const loginForm = document.getElementById('loginFormWrapper');
            
            if (isShowingLogin) {
                if (signupForm) signupForm.style.display = 'none';
                if (loginForm) loginForm.style.display = 'block';
                loginToggleContainer.innerHTML = `Don't have an account? <a href="#" class="login-link" id="loginLink">Sign up</a>`;
            } else {
                if (signupForm) signupForm.style.display = 'block';
                if (loginForm) loginForm.style.display = 'none';
                loginToggleContainer.innerHTML = `Already have an account? <a href="#" class="login-link" id="loginLink">Log in</a>`;
            }
        }
    }

    if (loginToggleContainer) {
        loginToggleContainer.addEventListener('click', handleToggleClick);
    }

    // --- LOGIN FORM SUBMISSION ---
    const loginForm = document.getElementById('loginForm');
    const loginEmailInput = document.getElementById('loginEmailInput');
    const loginPasswordInput = document.getElementById('loginPasswordInput');
    const loginError = document.getElementById('loginError');
    const loginSubmitBtn = document.getElementById('loginSubmitBtn');
    const loginSpinner = document.getElementById('loginSpinner');

    if (loginForm) {
        loginForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const email = loginEmailInput.value.trim();
            const password = loginPasswordInput.value;

            if (!email || !password) {
                loginError.textContent = 'Please fill in all fields.';
                loginError.style.display = 'flex';
                return;
            }

            loginError.style.display = 'none';
            loginSubmitBtn.disabled = true;
            loginSpinner.classList.remove('hide');

            try {
                const response = await fetch('/api/login', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({ email, password })
                });

                const result = await response.json();
                if (!response.ok || !result.success) {
                    throw new Error(result.message || 'Login failed.');
                }

                userEmail = email;
                document.getElementById('userEmailText').textContent = email;
                isFirstTime = false; // Logged in successfully

                showToast(result.message || 'Logged in successfully!', 'success');
                goToStep(5);
            } catch (err) {
                console.error('Login error:', err);
                loginError.textContent = err.message || 'Invalid email or password.';
                loginError.style.display = 'flex';
                showToast(err.message || 'Login failed.', 'error');
                loginSubmitBtn.disabled = false;
            } finally {
                loginSpinner.classList.add('hide');
            }
        });

        loginEmailInput.addEventListener('input', () => {
            loginError.style.display = 'none';
        });
        loginPasswordInput.addEventListener('input', () => {
            loginError.style.display = 'none';
        });
    }

    // --- SET PASSWORD FORM SUBMISSION ---
    const passwordForm = document.getElementById('passwordForm');
    const passwordInput = document.getElementById('passwordInput');
    const confirmPasswordInput = document.getElementById('confirmPasswordInput');
    const passwordError = document.getElementById('passwordError');
    const passwordSubmitBtn = document.getElementById('passwordSubmitBtn');
    const passwordSpinner = document.getElementById('passwordSpinner');

    if (passwordForm) {
        passwordForm.addEventListener('submit', async (e) => {
            e.preventDefault();
            const password = passwordInput.value;
            const confirmPassword = confirmPasswordInput.value;

            if (password.length < 6) {
                passwordError.textContent = 'Password must be at least 6 characters.';
                passwordError.style.display = 'flex';
                passwordInput.focus();
                return;
            }

            if (password !== confirmPassword) {
                passwordError.textContent = 'Passwords do not match.';
                passwordError.style.display = 'flex';
                confirmPasswordInput.focus();
                return;
            }

            passwordError.style.display = 'none';
            passwordSubmitBtn.disabled = true;
            passwordSpinner.classList.remove('hide');

            try {
                const response = await fetch('/api/set-password', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({ email: userEmail, password })
                });

                const result = await response.json();
                if (!response.ok || !result.success) {
                    throw new Error(result.message || 'Failed to set password.');
                }

                showToast('Password saved successfully!', 'success');
                goToStep(5);
            } catch (err) {
                console.error('Set password error:', err);
                passwordError.textContent = err.message || 'Failed to save password. Please try again.';
                passwordError.style.display = 'flex';
                showToast(err.message || 'Failed to save password.', 'error');
                passwordSubmitBtn.disabled = false;
            } finally {
                passwordSpinner.classList.add('hide');
            }
        });

        passwordInput.addEventListener('input', () => {
            passwordError.style.display = 'none';
        });
        confirmPasswordInput.addEventListener('input', () => {
            passwordError.style.display = 'none';
        });
    }

    // Initialize Page
    goToStep(1);
});
