import { ethers } from 'ethers';
import { BlockchainHelper } from './blockchain.js';
import { WalletConnectHelper } from './walletConnect.js';
import { showLoggedInUI, showLoggedOutUI } from './ui.js';

// 全局变量
let tokenInfoMap = new Map();
let blockchainHelper = null;
let walletConnectHelper = null;
let orderBookContract = null;
// 事件监听器状态标记，确保只启动一次
let orderBookEventListenerStarted = false;

// ERC20合约ABI（从环境变量获取）
const erc20Abi = JSON.parse(import.meta.env.VITE_ERC20_ABI);

// OrderBook合约地址（从环境变量获取）
const ORDERBOOK_CONTRACT_ADDRESS = import.meta.env.VITE_ORDERBOOK_CONTRACT_ADDRESS;

// OrderBook合约ABI（简化版，只包含需要的方法）
const orderBookAbi = JSON.parse(import.meta.env.VITE_BTY_ORDERBOOK_ABI);

// 从localStorage加载token信息
function loadTokenInfo() {
    const tokenInfoJson = localStorage.getItem('tokenInfo');
    if (tokenInfoJson) {
        const tokenInfoObj = JSON.parse(tokenInfoJson);
        tokenInfoMap = new Map(Object.entries(tokenInfoObj));
    }
}

// 保存token信息到localStorage
function saveTokenInfo() {
    const tokenInfoObj = Object.fromEntries(tokenInfoMap);
    // 转换 BigInt 为普通数字，确保可以序列化为 JSON
    const serializableObj = JSON.parse(JSON.stringify(tokenInfoObj, (key, value) => {
        if (typeof value === 'bigint') {
            return Number(value);
        }
        return value;
    }));
    localStorage.setItem('tokenInfo', JSON.stringify(serializableObj));
}

// 初始化区块链连接和辅助工具
async function initBlockchainHelpers() {
    if (!blockchainHelper) {
        blockchainHelper = new BlockchainHelper();
    }
    if (!walletConnectHelper) {
        walletConnectHelper = new WalletConnectHelper();
    }
    
    // 从 sessionStorage 获取当前连接的钱包类型
    const connectType = sessionStorage.getItem("connectWallet");
    const userAddress = sessionStorage.getItem("userAddress");
    
    // 只在用户已登录状态下才自动连接
    if (connectType && userAddress) {
        let provider = null;
        
        if (connectType === "WalletConnect") {
            // WalletConnect 连接
            await walletConnectHelper.walletProviderInit('BTY');
        } else {
            // MetaMask 或其他以太坊钱包连接
            provider = window.ethereum;
            if (provider) {
                await blockchainHelper.connectWallet(provider, 'BTY');
            }
        }
    }
    
    // 连接bty节点（无论是否登录，都需要连接节点获取合约信息）
    try {
        await blockchainHelper.initNodeProvider('BTY');
    } catch (error) {
        console.error('Failed to initialize BTY node provider:', error);
        // 显示用户友好的错误提示
        const errorMessage = error.message || '无法连接到 BTY 链节点，请检查网络连接或 RPC 配置';
        console.error(errorMessage);
        // 可以选择显示一个提示给用户，但不阻止页面加载
        // alert('警告: ' + errorMessage);
    }
    
    // 查询orderbook合约相关信息（只读操作，不需要登录）
    try {
        orderBookContract = await blockchainHelper.getOrderBookContract(false);
        
        // 查询合约是否暂停
        const isPaused = await orderBookContract.paused();
        console.log("Contract paused:", isPaused);
        
        // 打印合约owner
        const owner = await orderBookContract.owner();
        console.log("Contract owner:", owner);
    } catch (error) {
        console.error('Failed to connect to orderbook contract:', error);
        // 如果合约连接失败，记录错误但不阻止页面加载
        console.warn('Orderbook contract connection failed, some features may not work');
    }
}

// 获取或刷新token信息
async function getTokenInfo(tokenAddress) {
    // 检查是否已有缓存
    if (tokenInfoMap.has(tokenAddress)) {
        const cachedTokenInfo = tokenInfoMap.get(tokenAddress);
        // 检查缓存中是否包含isPermitSupported字段，或者如果包含但为false，则重新检查
        if (cachedTokenInfo.hasOwnProperty('isPermitSupported') && cachedTokenInfo.isPermitSupported) {
            return cachedTokenInfo;
        } else {
            // 如果缓存中没有isPermitSupported字段，或者isPermitSupported为false，需要检查并更新
            console.log(`Updating token info for ${tokenAddress} - ${cachedTokenInfo.hasOwnProperty('isPermitSupported') ? 'rechecking Permit support' : 'adding Permit support check'}`);
            updateLoadingStatus('正在初始化页面...', `检查代币 ${cachedTokenInfo.symbol} 的授权机制...`);
            try {
                // 直接使用blockchainHelper的节点提供者，确保支持调用操作
                const nodeProvider = await blockchainHelper.getNodeProvider('BTY');
                console.log('Using node provider for Permit check:', nodeProvider);
                
                // 检查token是否支持Permit机制
                let isPermitSupported = false;
                try {
                    // 方法1：使用supportsInterface检查ERC20 Permit接口
                    // ERC20 Permit的接口ID (EIP-2612)
                    const ERC20_PERMIT_INTERFACE_ID = '0x6e71edae';
                    console.log('Checking if contract supports ERC20 Permit interface:', ERC20_PERMIT_INTERFACE_ID);
                    
                    const interfaceCheckContract = new ethers.Contract(tokenAddress, [
                        "function supportsInterface(bytes4 interfaceId) external view returns (bool)"
                    ], nodeProvider);
                    
                    try {
                        isPermitSupported = await interfaceCheckContract.supportsInterface(ERC20_PERMIT_INTERFACE_ID);
                        console.log(`Token ${cachedTokenInfo.symbol} (${tokenAddress}) supports ERC20 Permit via supportsInterface:`, isPermitSupported);
                    } catch (interfaceError) {
                        console.warn('Failed to check ERC20 Permit support via supportsInterface:', interfaceError.message);
                        
                        // 方法2：如果supportsInterface失败，尝试直接调用nonces方法
                        console.log('Falling back to direct nonces method call');
                        try {
                            // 创建包含nonces方法的合约实例
                            const permitCheckContract = new ethers.Contract(tokenAddress, ["function nonces(address owner) external view returns (uint256)"], nodeProvider);
                            // 尝试调用nonces方法，如果成功则说明支持Permit
                            // 使用0x0000000000000000000000000000000000000000作为owner地址，因为只是检查方法是否存在
                            await permitCheckContract.nonces('0x0000000000000000000000000000000000000000');
                            isPermitSupported = true;
                            console.log(`Token ${cachedTokenInfo.symbol} (${tokenAddress}) supports ERC20 Permit via direct call: true`);
                        } catch (noncesError) {
                            console.log(`Token ${cachedTokenInfo.symbol} (${tokenAddress}) supports ERC20 Permit via direct call: false`);
                            console.log('Nonces method call error details:', {
                                message: noncesError.message,
                                name: noncesError.name,
                                code: noncesError.code,
                                stack: noncesError.stack
                            });
                            isPermitSupported = false;
                        }
                    }
                } catch (error) {
                    console.error(`Error checking Permit support for ${tokenAddress}:`, error);
                    isPermitSupported = false;
                }
                
                // 更新缓存的token信息
                const updatedTokenInfo = {
                    ...cachedTokenInfo,
                    isPermitSupported
                };
                console.log("Updated token info:", updatedTokenInfo);
                tokenInfoMap.set(tokenAddress, updatedTokenInfo);
                saveTokenInfo();
                
                return updatedTokenInfo;
            } catch (error) {
                console.error(`Error updating token info for ${tokenAddress}:`, error);
                // 返回带默认isPermitSupported的缓存信息
                const updatedTokenInfo = {
                    ...cachedTokenInfo,
                    isPermitSupported: false
                };
                tokenInfoMap.set(tokenAddress, updatedTokenInfo);
                saveTokenInfo();
                return updatedTokenInfo;
            }
        }
    }
    
    try {
        updateLoadingStatus('正在初始化页面...', `获取代币信息 ${tokenAddress.substring(0, 6)}...`);
        // 通过erc20 方法获取对应的name和symbol
        const erc20Contract = await blockchainHelper.getErc20Contract(tokenAddress, false);
        // 并行发送多个RPC请求
        const [symbol, name, decimals] = await Promise.all([
            erc20Contract.symbol(),
            erc20Contract.name(),
            erc20Contract.decimals()
        ]);
        
        updateLoadingStatus('正在初始化页面...', `检查代币 ${symbol} 的授权机制...`);
        // 检查token是否支持Permit机制
                let isPermitSupported = false;
                try {
                    // 直接使用blockchainHelper的节点提供者，确保支持调用操作
                const nodeProvider = await blockchainHelper.getNodeProvider('BTY');
                console.log('Using node provider for Permit check:', nodeProvider);
                
                // 方法1：使用supportsInterface检查ERC20 Permit接口
                // ERC20 Permit的接口ID (EIP-2612)
                const ERC20_PERMIT_INTERFACE_ID = '0x6e71edae';
                console.log('Checking if contract supports ERC20 Permit interface:', ERC20_PERMIT_INTERFACE_ID);
                
                try {
                    const interfaceCheckContract = new ethers.Contract(tokenAddress, [
                        "function supportsInterface(bytes4 interfaceId) external view returns (bool)"
                    ], nodeProvider);
                    
                    isPermitSupported = await interfaceCheckContract.supportsInterface(ERC20_PERMIT_INTERFACE_ID);
                    console.log(`Token ${symbol} (${tokenAddress}) supports ERC20 Permit via supportsInterface:`, isPermitSupported);
                } catch (interfaceError) {
                    console.warn('Failed to check ERC20 Permit support via supportsInterface:', interfaceError.message);
                    
                    // 方法2：如果supportsInterface失败，尝试直接调用nonces方法
                    console.log('Falling back to direct nonces method call');
                    try {
                        // 创建包含nonces方法的合约实例
                        const permitCheckContract = new ethers.Contract(tokenAddress, ["function nonces(address owner) external view returns (uint256)"], nodeProvider);
                        // 尝试调用nonces方法，如果成功则说明支持Permit
                        // 使用0x0000000000000000000000000000000000000000作为owner地址，因为只是检查方法是否存在
                        await permitCheckContract.nonces('0x0000000000000000000000000000000000000000');
                        isPermitSupported = true;
                        console.log(`Token ${symbol} (${tokenAddress}) supports ERC20 Permit via direct call: true`);
                    } catch (noncesError) {
                        console.log(`Token ${symbol} (${tokenAddress}) supports ERC20 Permit via direct call: false`);
                        console.log('Nonces method call error details:', {
                            message: noncesError.message,
                            name: noncesError.name,
                            code: noncesError.code,
                            stack: noncesError.stack
                        });
                        isPermitSupported = false;
                    }
                }
                } catch (error) {
                    console.error(`Error checking Permit support for ${tokenAddress}:`, error);
                    isPermitSupported = false;
                }
        
        console.log(`Token basic info for ${tokenAddress}:`, { symbol, name, decimals });
        
        // 立即返回基本代币信息，Permit支持将在后台更新
        const tokenInfo = { symbol, name, decimals, isPermitSupported: false };
        tokenInfoMap.set(tokenAddress, tokenInfo);
        saveTokenInfo();
        
        // 后台异步检查Permit支持
        checkPermitSupportAsync(tokenAddress, tokenInfo);
        
        return tokenInfo;
    } catch (error) {
        console.error(`Error getting token info for ${tokenAddress}:`, error);
        // 返回默认值
        return { symbol: tokenAddress.substring(0, 6) + '...', name: 'Unknown Token', decimals: 18, isPermitSupported: false };
    }
}

// 后台异步检查Permit支持
async function checkPermitSupportAsync(tokenAddress, tokenInfo) {
    try {
        console.log(`Checking Permit support for ${tokenAddress} (${tokenInfo.symbol})...`);
        updateLoadingStatus('正在初始化页面...', `检查代币 ${tokenInfo.symbol} 的授权机制...`);
        
        // 获取节点提供者
        const nodeProvider = await blockchainHelper.getNodeProvider('BTY');
        
        // 方法1：使用supportsInterface检查ERC20 Permit接口
        const ERC20_PERMIT_INTERFACE_ID = '0x6e71edae';
        let isPermitSupported = false;
        
        try {
            const interfaceCheckContract = new ethers.Contract(tokenAddress, [
                "function supportsInterface(bytes4 interfaceId) external view returns (bool)"
            ], nodeProvider);
            
            isPermitSupported = await interfaceCheckContract.supportsInterface(ERC20_PERMIT_INTERFACE_ID);
            console.log(`Token ${tokenInfo.symbol} (${tokenAddress}) supports ERC20 Permit via supportsInterface:`, isPermitSupported);
        } catch (interfaceError) {
            console.warn('Failed to check ERC20 Permit support via supportsInterface:', interfaceError.message);
            
            // 方法2：如果supportsInterface失败，尝试直接调用nonces方法
            try {
                const permitCheckContract = new ethers.Contract(tokenAddress, ["function nonces(address owner) external view returns (uint256)"], nodeProvider);
                await permitCheckContract.nonces('0x0000000000000000000000000000000000000000');
                isPermitSupported = true;
                console.log(`Token ${tokenInfo.symbol} (${tokenAddress}) supports ERC20 Permit via direct call: true`);
            } catch (noncesError) {
                console.log(`Token ${tokenInfo.symbol} (${tokenAddress}) supports ERC20 Permit via direct call: false`);
                isPermitSupported = false;
            }
        }
        
        // 更新缓存的token信息
        const updatedTokenInfo = {
            ...tokenInfo,
            isPermitSupported
        };
        console.log("Updated token info with Permit support:", updatedTokenInfo);
        tokenInfoMap.set(tokenAddress, updatedTokenInfo);
        saveTokenInfo();
    } catch (error) {
        console.error(`Error checking Permit support for ${tokenAddress}:`, error);
        // 错误时不影响主流程
    }
}

// 获取所有允许交易的token列表
async function getAllowedTokens() {
    try {
        // 获取合约getAllAllowedTokens
        const allowedTokens = await orderBookContract.getAllowedTokens();
        console.log("Allowed tokens:", allowedTokens);
        return allowedTokens;

    } catch (error) {
        console.error('Error getting allowed tokens from contract:', error);
        // 失败时返回默认token列表
        return [
            '0x55d398326f99059fF775485246999027B3197955', // USDT
            '0x2170Ed0880ac9A755fd29B2688956BD959F933F8', // BNB
            '0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c'  // BTCB
        ];
    }
}

// 更新加载状态
function updateLoadingStatus(text, subtext) {
    const loadingText = document.getElementById('loading-text');
    const loadingSubtext = document.getElementById('loading-subtext');
    if (loadingText) loadingText.textContent = text;
    if (loadingSubtext) loadingSubtext.textContent = subtext;
}

// 隐藏加载进度条
function hideLoading() {
    const loadingElement = document.getElementById('global-loading');
    if (loadingElement) {
        loadingElement.style.display = 'none';
    }
}

// 初始化token信息
async function initTokenInfo() {
    loadTokenInfo();
    
    // 初始化区块链连接和辅助工具
    updateLoadingStatus('正在初始化页面...', '准备连接区块链网络...');
    await initBlockchainHelpers();
    
    // 获取允许交易的token列表
    updateLoadingStatus('正在初始化页面...', '获取交易代币列表...');
    const allowedTokens = await getAllowedTokens();
    
    console.log(`Found ${allowedTokens.length} allowed tokens`);
    
    // 批量并行获取token信息
    const batchSize = 5; // 每批处理的代币数量
    const batches = [];
    
    // 将代币分成多个批次
    for (let i = 0; i < allowedTokens.length; i += batchSize) {
        batches.push(allowedTokens.slice(i, i + batchSize));
    }
    
    // 逐个批次处理
    for (let i = 0; i < batches.length; i++) {
        const batch = batches[i];
        updateLoadingStatus('正在初始化页面...', `加载代币信息 (批次 ${i + 1}/${batches.length})...`);
        console.log(`Processing batch ${i + 1}/${batches.length} with ${batch.length} tokens`);
        
        // 并行处理当前批次的所有代币
        await Promise.all(batch.map(tokenAddress => {
            console.log(`Processing token: ${tokenAddress}`);
            return getTokenInfo(tokenAddress);
        }));
    }
    
    // 更新token选择下拉框
    updateLoadingStatus('正在初始化页面...', '更新代币选择列表...');
    updateTokenSelect(allowedTokens);
}

// 更新token选择UI - 初始化搜索功能
function updateTokenSelect(allowedTokens) {
    // 存储所有允许的代币，用于搜索
    window.allAllowedTokens = allowedTokens;
    
    // 初始化搜索事件监听
    const searchInput = document.getElementById('token_search');
    const clearButton = document.getElementById('clear_search');
    const searchResults = document.getElementById('token_search_results');
    const orderLimitSelect = document.getElementById('order_limit');
    
    // 搜索输入事件
    searchInput.addEventListener('input', handleTokenSearch);
    
    // 清除搜索按钮事件
    clearButton.addEventListener('click', clearTokenSearch);
    
    // 订单数量限制变更事件
    if (orderLimitSelect) {
        orderLimitSelect.addEventListener('change', () => {
            // 获取当前选中的代币地址
            const selectedTokenAddress = localStorage.getItem('lastSelectedToken');
            if (selectedTokenAddress) {
                populateOrderBook(selectedTokenAddress);
            }
        });
    }
    
    // 点击页面其他地方关闭搜索结果
    document.addEventListener('click', (e) => {
        if (!searchInput.contains(e.target) && !searchResults.contains(e.target)) {
            searchResults.style.display = 'none';
        }
    });
    
    // 优先从localStorage读取上次选择的代币地址
    let selectedTokenAddress = localStorage.getItem('lastSelectedToken');
    
    // 检查上次选择的代币是否在允许的代币列表中
    if (!allowedTokens.includes(selectedTokenAddress)) {
        // 如果不在，使用第一个代币
        selectedTokenAddress = allowedTokens[0];
    }
    
    // 初始化显示选中代币的订单簿
    if (selectedTokenAddress) {
        // 获取代币信息并更新搜索输入框
        const tokenInfo = tokenInfoMap.get(selectedTokenAddress);
        if (tokenInfo) {
            document.getElementById('token_search').value = `${tokenInfo.symbol} (${tokenInfo.name})`;
        }
        
        // 更新订单簿
        populateOrderBook(selectedTokenAddress);
    }
}

// 处理代币搜索
function handleTokenSearch() {
    const searchInput = document.getElementById('token_search');
    const searchTerm = searchInput.value.toLowerCase();
    const searchResults = document.getElementById('token_search_results');
    
    if (!searchTerm.trim()) {
        searchResults.style.display = 'none';
        return;
    }
    
    // 检查是否是搜索历史中的显示文本格式（如 "USDT (Tether)"）
    const displayTextPattern = /^(.+?)\s*\((.+)\)$/;
    const displayTextMatch = searchTerm.match(displayTextPattern);
    
    if (displayTextMatch) {
        // 从显示文本中提取符号和名称
        const symbol = displayTextMatch[1].trim();
        const name = displayTextMatch[2].trim();
        
        // 查找匹配的代币地址
        let matchedTokenAddress = null;
        for (const tokenAddress of window.allAllowedTokens) {
            const tokenInfo = tokenInfoMap.get(tokenAddress);
            if (tokenInfo && tokenInfo.symbol.toLowerCase() === symbol.toLowerCase() && tokenInfo.name.toLowerCase() === name.toLowerCase()) {
                matchedTokenAddress = tokenAddress;
                break;
            }
        }
        
        // 如果找到匹配的代币地址，直接选择它
        if (matchedTokenAddress) {
            const tokenInfo = tokenInfoMap.get(matchedTokenAddress);
            if (tokenInfo) {
                selectToken(matchedTokenAddress, tokenInfo);
                searchResults.style.display = 'none';
                return;
            }
        }
    }
    
    // 过滤代币
    const filteredTokens = window.allAllowedTokens.filter(tokenAddress => {
        const tokenInfo = tokenInfoMap.get(tokenAddress);
        if (!tokenInfo) return false;
        
        // 搜索代币名称、符号或地址
        const nameMatch = tokenInfo.name.toLowerCase().includes(searchTerm);
        const symbolMatch = tokenInfo.symbol.toLowerCase().includes(searchTerm);
        const addressMatch = tokenAddress.toLowerCase().includes(searchTerm);
        
        return nameMatch || symbolMatch || addressMatch;
    });
    
    // 显示搜索结果
    displaySearchResults(filteredTokens);
}

// 显示搜索结果
function displaySearchResults(tokens) {
    const searchResults = document.getElementById('token_search_results');
    searchResults.innerHTML = '';
    
    if (tokens.length === 0) {
        searchResults.innerHTML = '<div class="p-3 text-muted">未找到代币</div>';
        searchResults.style.display = 'block';
        return;
    }
    
    // 创建结果项
    tokens.forEach(tokenAddress => {
        const tokenInfo = tokenInfoMap.get(tokenAddress);
        if (!tokenInfo) return;
        
        const resultItem = document.createElement('div');
        resultItem.className = 'p-3 hover:bg-gray-100 cursor-pointer border-bottom border-gray-100';
        resultItem.style.padding = '8px 12px';
        resultItem.style.borderBottom = '1px solid #e9ecef';
        resultItem.style.cursor = 'pointer';
        
        // 添加悬停效果
        resultItem.addEventListener('mouseenter', () => {
            resultItem.style.backgroundColor = '#f8f9fa';
        });
        
        resultItem.addEventListener('mouseleave', () => {
            resultItem.style.backgroundColor = 'transparent';
        });
        
        // 点击选择代币
        resultItem.addEventListener('click', () => {
            selectToken(tokenAddress, tokenInfo);
            document.getElementById('token_search_results').style.display = 'none';
        });
        
        // 显示代币信息
        resultItem.innerHTML = `
            <div style="font-weight: 600;">${tokenInfo.symbol}</div>
            <div style="font-size: 12px; color: #6c757d;">${tokenInfo.name}</div>
            <div style="font-size: 10px; color: #adb5bd; margin-top: 2px;">${tokenAddress.slice(0, 6)}...${tokenAddress.slice(-4)}</div>
        `;
        
        searchResults.appendChild(resultItem);
    });
    
    searchResults.style.display = 'block';
}

// 选择代币
function selectToken(tokenAddress, tokenInfo) {
    // 更新搜索输入框显示
    document.getElementById('token_search').value = `${tokenInfo.symbol} (${tokenInfo.name})`;
    
    // 将选择的代币地址保存到localStorage
    localStorage.setItem('lastSelectedToken', tokenAddress);
    
    // 更新订单簿
    populateOrderBook(tokenAddress);
}

// 清除代币搜索
function clearTokenSearch() {
    document.getElementById('token_search').value = '';
    document.getElementById('token_search_results').style.display = 'none';
}

// 移除按价格成交相关的代码，改为按订单ID成交

// 填充订单簿 - 从合约获取真实数据
// 填充订单簿 - 从合约获取真实数据
async function populateOrderBook(tokenAddress) {
    // 显示加载状态
    const sellContainer = document.getElementById('sell_orders');
    const buyContainer = document.getElementById('buy_orders');
    sellContainer.innerHTML = `
        <div class="loading-spinner">
            <div class="spinner"></div>
            <div>正在加载卖单...</div>
        </div>
    `;
    buyContainer.innerHTML = `
        <div class="loading-spinner">
            <div class="spinner"></div>
            <div>正在加载买单...</div>
        </div>
    `;
    
    // 每次刷新订单簿时，检查事件监听器是否已经启动，如果没有则尝试启动
    if (!orderBookEventListenerStarted) {
        console.log('Event listener not started, attempting to start...');
        await startOrderBookEventListener();
    }
    
    // 检查tokenAddress是否有效
    if (!tokenAddress || typeof tokenAddress !== 'string') {
        console.error('Invalid tokenAddress provided to populateOrderBook:', tokenAddress);
        // 使用默认代币或第一个可用代币
        tokenAddress = localStorage.getItem('lastSelectedToken') || localStorage.getItem('currentTokenAddress');
        if (!tokenAddress && window.allAllowedTokens && window.allAllowedTokens.length > 0) {
            tokenAddress = window.allAllowedTokens[0];
        }
        if (!tokenAddress) {
            console.error('No valid token address available');
            sellContainer.innerHTML = '<div class="empty-orders"><i class="fas fa-exclamation-circle"></i><div>加载订单簿失败：无效的代币地址</div></div>';
            buyContainer.innerHTML = '<div class="empty-orders"><i class="fas fa-exclamation-circle"></i><div>加载订单簿失败：无效的代币地址</div></div>';
            return;
        }
        console.log('Using fallback tokenAddress:', tokenAddress);
    }
    
    try {
        // 获取当前token的信息，包括decimals
        const tokenInfo = tokenInfoMap.get(tokenAddress);
        if (!tokenInfo) {
            console.error('Token info not found for address:', tokenAddress);
            sellContainer.innerHTML = '<div class="empty-orders"><i class="fas fa-exclamation-circle"></i><div>加载订单簿失败：未找到代币信息</div></div>';
            buyContainer.innerHTML = '<div class="empty-orders"><i class="fas fa-exclamation-circle"></i><div>加载订单簿失败：未找到代币信息</div></div>';
            return;
        }
        // 从合约获取真实的买卖单数据
        const buyOrders = await blockchainHelper.getActiveBuyOrders(tokenAddress);
        const sellOrders = await blockchainHelper.getActiveSellOrders(tokenAddress);
        
        // 获取显示限制数量
        const orderLimitSelect = document.getElementById('order_limit');
        const orderLimit = orderLimitSelect ? parseInt(orderLimitSelect.value, 10) : 10;
        
        // 填充卖单
        sellContainer.innerHTML = `
            <div class="order-item header">
                <div>
                    <div class="small text-muted">价格(bty)</div>
                </div>
                <div>
                    <div class="small text-muted">数量</div>
                </div>
                <div>
                    <div class="small text-muted">总价(bty)</div>
                </div>
                <div>
                    <div class="small text-muted">操作</div>
                </div>
            </div>
        `;
        
        // 按价格从高到低排序卖单列表
        // 创建数组副本，因为从合约获取的数组可能是只读的
        const sortedSellOrders = [...sellOrders].sort((a, b) => {
            // 价格是 BigInt 类型，使用 BigInt 比较运算符
            if (a.price < b.price) return 1; // 价格低的排后面
            if (a.price > b.price) return -1; // 价格高的排前面
            return 0;
        });
        
        // 限制显示的订单数量
        const limitedSellOrders = sortedSellOrders.slice(0, orderLimit);
        
        limitedSellOrders.forEach(order => {
            // 先将 BigInt 转换为普通数字
            const price = Number(order.price); // 价格是1 token 需要多少 wei 的 ETH (合约返回的是乘以1e18后的价格)
            const amount = Number(order.amount); // 数量是 wei 单位的 token 数量
            const filledAmount = Number(order.filledAmount); // 已成交数量
            const orderId = Number(order.orderId); // 订单ID
            
            // 计算实际可用数量：总量 - 已成交数量
            const availableAmount = amount - filledAmount;
            if (availableAmount <= 0) return; // 如果可用数量为0，跳过该订单
            
            // 价格默认是乘以1e18的，所以前端显示要除以1e18
            const displayPrice = price / 1e18;
            // 考虑token的decimals，将数量转换为可读格式
            const displayAmount = availableAmount / (10 ** tokenInfo.decimals);
            // 计算总价，使用普通数字进行运算
            const total = (price * displayAmount) / 1e18;
            
            // 价格和数量都保留2位小数显示，总价保留4位小数
            const displayAmountStr = displayAmount.toFixed(2);
            const displayPriceStr = displayPrice.toFixed(2);
            // 总价保留4位小数
            const displayTotalStr = total.toFixed(4);
            
            const orderElement = document.createElement('div');
            orderElement.className = 'order-item sell';
            orderElement.innerHTML = `
                <div class="order-price">${displayPriceStr}</div>
                <div>${displayAmountStr}</div>
                <div>${displayTotalStr}</div>
                <div>
                    <button class="btn btn-sm btn-danger" onclick="fillOrder('${orderId}', '${tokenAddress}', 'sell', ${displayAmount})">买入</button>
                </div>
            `;
            sellContainer.appendChild(orderElement);
        });
        
        // 如果没有卖单，显示空状态
        if (limitedSellOrders.length === 0) {
            sellContainer.innerHTML += '<div class="empty-orders"><i class="fas fa-coins"></i><div>暂无卖单</div></div>';
        }
        
        // 填充买单
        buyContainer.innerHTML = `
            <div class="order-item header">
                <div>
                    <div class="small text-muted">价格(bty)</div>
                </div>
                <div>
                    <div class="small text-muted">数量</div>
                </div>
                <div>
                    <div class="small text-muted">总价(bty)</div>
                </div>
                <div>
                    <div class="small text-muted">操作</div>
                </div>
            </div>
        `;
        
        // 按价格从高到低排序买单列表
        // 创建数组副本，因为从合约获取的数组可能是只读的
        const sortedBuyOrders = [...buyOrders].sort((a, b) => {
            // 价格是 BigInt 类型，使用 BigInt 比较运算符
            if (a.price < b.price) return 1; // 价格低的排后面
            if (a.price > b.price) return -1; // 价格高的排前面
            return 0;
        });
        
        // 限制显示的订单数量
        const limitedBuyOrders = sortedBuyOrders.slice(0, orderLimit);
        
        limitedBuyOrders.forEach(order => {
            // 先将 BigInt 转换为普通数字
            const price = Number(order.price); // 价格是1 token 需要多少 wei 的 ETH (合约返回的是乘以1e18后的价格)
            const amount = Number(order.amount); // 数量是 wei 单位的 token 数量
            const filledAmount = Number(order.filledAmount); // 已成交数量
            const orderId = Number(order.orderId); // 订单ID
            
            // 计算实际可用数量：总量 - 已成交数量
            const availableAmount = amount - filledAmount;
            if (availableAmount <= 0) return; // 如果可用数量为0，跳过该订单
            
            // 价格默认是乘以1e18的，所以前端显示要除以1e18
            const displayPrice = price / 1e18;
            // 考虑token的decimals，将数量转换为可读格式
            const displayAmount = availableAmount / (10 ** tokenInfo.decimals);
            // 计算总价，使用普通数字进行运算
            const total = (price * displayAmount) / 1e18;
            
            // 价格和数量都保留2位小数显示，总价保留4位小数
            const displayAmountStr = displayAmount.toFixed(2);
            const displayPriceStr = displayPrice.toFixed(2);
            // 总价保留4位小数
            const displayTotalStr = total.toFixed(4);
            
            const orderElement = document.createElement('div');
            orderElement.className = 'order-item buy';
            orderElement.innerHTML = `
                <div class="order-price">${displayPriceStr}</div>
                <div>${displayAmountStr}</div>
                <div>${displayTotalStr}</div>
                <div>
                    <button class="btn btn-sm btn-success" onclick="fillOrder('${orderId}', '${tokenAddress}', 'buy', ${displayAmount})">卖出</button>
                </div>
            `;
            buyContainer.appendChild(orderElement);
        });
        
        // 如果没有买单，显示空状态
        if (limitedBuyOrders.length === 0) {
            buyContainer.innerHTML += '<div class="empty-orders"><i class="fas fa-coins"></i><div>暂无买单</div></div>';
        }
        
        console.log(`Order book populated for token ${tokenInfo.symbol}`);
    } catch (error) {
        console.error('Error populating order book:', error);
        // 显示错误信息
        sellContainer.innerHTML = '<div class="empty-orders"><i class="fas fa-exclamation-circle"></i><div>加载卖单失败</div></div>';
        buyContainer.innerHTML = '<div class="empty-orders"><i class="fas fa-exclamation-circle"></i><div>加载买单失败</div></div>';
    }
}

// 获取用户地址
function getUserAddress() {
    return sessionStorage.getItem('userAddress');
}

// 生成交易历史的本地存储键名
// 支持两种格式：
// 1. tradeHistory_用户地址 - 存储所有交易
// 2. tradeHistory_用户地址_token地址 - 存储对应token的交易
function getTradeHistoryKey(tokenAddress = null) {
    const userAddress = getUserAddress();
    if (!userAddress) {
        return 'tradeHistory';
    }
    
    if (tokenAddress) {
        return `tradeHistory_${userAddress.toLowerCase()}_${tokenAddress.toLowerCase()}`;
    } else {
        return `tradeHistory_${userAddress.toLowerCase()}`;
    }
}

// 从本地缓存获取交易历史数据
function getTradeHistoryFromCache(tokenAddress = null) {
    const key = getTradeHistoryKey(tokenAddress);
    const cachedHistory = localStorage.getItem(key);
    return cachedHistory ? JSON.parse(cachedHistory) : [];
}

// 保存交易历史数据到本地缓存
function saveTradeHistoryToCache(tradeHistory, tokenAddress = null) {
    const key = getTradeHistoryKey(tokenAddress);
    // 限制最多保存100条交易记录
    const limitedHistory = tradeHistory.slice(0, 100);
    localStorage.setItem(key, JSON.stringify(limitedHistory));
}

// 添加新的交易记录到本地缓存（带去重）
function addTradeToHistory(trade) {
    console.log('addTradeToHistory called with trade:', trade);
    
    const userAddress = getUserAddress();
    console.log('User address from sessionStorage:', userAddress);
    
    if (!userAddress) {
        console.warn('No user address found, skipping trade history save');
        return;
    }
    
    // 添加用户地址到交易记录
    const tradeWithAddress = {
        ...trade,
        userAddress: userAddress.toLowerCase()
    };
    
    console.log('Trade record with address:', tradeWithAddress);
    
    // 保存到所有交易的存储中（tradeHistory_用户地址）
    const allTradeHistory = getTradeHistoryFromCache();
    console.log('All trades history before add:', allTradeHistory.length);
    
    // 去重逻辑：检查是否已经存在相同的交易记录
    // 使用orderId和timestamp的组合作为唯一标识符
    const isDuplicateInAll = allTradeHistory.some(existingTrade => 
        existingTrade.orderId === tradeWithAddress.orderId && 
        existingTrade.timestamp === tradeWithAddress.timestamp
    );
    
    console.log('Is duplicate in all trades:', isDuplicateInAll);
    
    if (!isDuplicateInAll) {
        // 添加到数组开头
        allTradeHistory.unshift(tradeWithAddress);
        saveTradeHistoryToCache(allTradeHistory);
        console.log('Trade record added to all trades history:', tradeWithAddress.orderId);
        console.log('All trades history after add:', allTradeHistory.length);
    }
    
    // 保存到对应token的存储中（tradeHistory_用户地址_token地址）
    if (trade.token && trade.token !== 'unknown') {
        console.log('Saving to token-specific history:', trade.token);
        const tokenTradeHistory = getTradeHistoryFromCache(trade.token);
        console.log('Token-specific history before add:', tokenTradeHistory.length);
        
        // 去重逻辑
        const isDuplicateInToken = tokenTradeHistory.some(existingTrade => 
            existingTrade.orderId === tradeWithAddress.orderId && 
            existingTrade.timestamp === tradeWithAddress.timestamp
        );
        
        console.log('Is duplicate in token-specific history:', isDuplicateInToken);
        
        if (!isDuplicateInToken) {
            // 添加到数组开头
            tokenTradeHistory.unshift(tradeWithAddress);
            saveTradeHistoryToCache(tokenTradeHistory, trade.token);
            console.log('Trade record added to token-specific history:', tradeWithAddress.orderId, trade.token);
            console.log('Token-specific history after add:', tokenTradeHistory.length);
        }
    } else {
        console.warn('Trade token is missing or unknown, skipping token-specific history save:', trade.token);
    }
}

// 填充交易历史 - 从本地缓存获取数据
function populateTradeHistory() {
    const userAddress = getUserAddress();
    const historyContainer = document.getElementById('trade_history');
    historyContainer.innerHTML = '';
    
    // 如果用户未连接钱包，显示提示信息
    if (!userAddress) {
        historyContainer.innerHTML = '<div class="empty-orders"><i class="fas fa-wallet"></i><div>请先连接钱包查看交易历史</div></div>';
        return;
    }
    
    // 获取当前选择的token地址
    const selectedTokenAddress = localStorage.getItem('lastSelectedToken');
    
    // 获取交易历史
    let tradeHistory;
    if (selectedTokenAddress) {
        // 从对应token的存储中获取交易数据
        tradeHistory = getTradeHistoryFromCache(selectedTokenAddress);
    } else {
        // 从所有交易的存储中获取交易数据
        tradeHistory = getTradeHistoryFromCache();
    }
    
    // 如果没有交易历史，显示提示信息
    if (tradeHistory.length === 0) {
        if (selectedTokenAddress) {
            historyContainer.innerHTML = '<div class="empty-orders"><i class="fas fa-history"></i><div>该代币暂无交易历史</div></div>';
        } else {
            historyContainer.innerHTML = '<div class="empty-orders"><i class="fas fa-history"></i><div>暂无交易历史</div></div>';
        }
        return;
    }
    
    // 添加表头，包含token列
    historyContainer.innerHTML = `
        <div class="order-item header">
            <div>
                <div class="small text-muted">时间</div>
            </div>
            <div>
                <div class="small text-muted">代币</div>
            </div>
            <div>
                <div class="small text-muted">价格(bty)</div>
            </div>
            <div>
                <div class="small text-muted">数量</div>
            </div>
            <div>
                <div class="small text-muted">类型</div>
            </div>
        </div>
    `;
    
    tradeHistory.forEach(trade => {
        // 获取token信息，显示代币符号
        let tokenDisplay = trade.token;
        if (trade.token && tokenInfoMap.has(trade.token)) {
            const tokenInfo = tokenInfoMap.get(trade.token);
            tokenDisplay = tokenInfo.symbol;
        } else if (trade.token === 'unknown') {
            tokenDisplay = 'Unknown';
        }
        
        const tradeElement = document.createElement('div');
        tradeElement.className = 'order-history-item';
        tradeElement.innerHTML = `
            <div>${trade.time}</div>
            <div>${tokenDisplay}</div>
            <div class="${trade.type === '买入' ? 'text-success' : 'text-danger'}">${trade.price}</div>
            <div>${trade.amount}</div>
            <div>${trade.type}</div>
        `;
        historyContainer.appendChild(tradeElement);
    });
}

// 填充我的订单 - 从链上获取真实数据，支持按类型过滤
async function populateMyOrders(orderType = null) {
    console.log('Populating my orders from blockchain...');
    console.log('Order type filter:', orderType);
    
    const ordersContainer = document.getElementById('my_orders');
    
    // 显示加载状态
            ordersContainer.innerHTML = '<div style="text-align: center; padding: 20px; color: #666;">加载我的订单中...</div>';
    
    try {
        // 检查是否已连接钱包
        const userAddress = sessionStorage.getItem('userAddress');
        const connectType = sessionStorage.getItem('connectWallet');
        
        if (!userAddress || !connectType) {
            console.warn('User not connected to wallet, showing demo orders');
            // 用户未连接，显示提示信息
            ordersContainer.innerHTML = '<div style="text-align: center; padding: 20px; color: #666;">请先连接钱包查看订单</div>';
            return;
        }
        
        console.log('User address:', userAddress);
        
        // 获取当前选中的代币地址
        let currentTokenAddress = localStorage.getItem('lastSelectedToken');
        if (!currentTokenAddress && window.allAllowedTokens && window.allAllowedTokens.length > 0) {
            currentTokenAddress = window.allAllowedTokens[0];
        }
        
        if (!currentTokenAddress) {
            ordersContainer.innerHTML = '<div style="text-align: center; padding: 20px; color: #666;">未选择代币</div>';
            return;
        }
        
        console.log('Current token address:', currentTokenAddress);
        
        // 从区块链获取用户的真实订单
        const contract = await blockchainHelper.getOrderBookContract(false);
        
        let myOrders = [];
        
        // 分页参数：从第0个开始，获取最多50个订单
        const offset = 0;
        const limit = 50;
        
        // 使用更新后的合约函数getOrdersByTokenAndUser，直接传入orderType参数
        let orderTypeEnum;
        if (orderType === 'BUY') {
            orderTypeEnum = 0; // BUY = 0
        } else if (orderType === 'SELL') {
            orderTypeEnum = 1; // SELL = 1
        } else {
            // 只支持BUY和SELL类型，默认为BUY
            console.warn('Unknown order type:', orderType, 'defaulting to BUY');
            orderTypeEnum = 0;
        }
        
        // 直接调用合约函数获取指定类型的订单，不再需要前端过滤
        myOrders = await contract.getOrdersByTokenAndUser(
            currentTokenAddress, 
            userAddress, 
            orderTypeEnum, 
            offset, 
            limit
        );
        console.log('Orders from contract:', myOrders);
        
        // 清空容器
        ordersContainer.innerHTML = '';
        
        // 如果没有订单，显示提示
        if (myOrders.length === 0) {
            ordersContainer.innerHTML = `<div style="text-align: center; padding: 20px; color: #666;">未找到${orderType ? (orderType === 'BUY' ? '买单' : '卖单') : ''}</div>`;
            return;
        }
        
        // 遍历订单并显示
        for (const order of myOrders) {
            try {
                // 将BigInt转换为普通数字
                const orderId = Number(order.orderId);
                const price = Number(order.price);
                const amount = Number(order.amount);
                const filledAmount = Number(order.filledAmount);
                const orderTypeFromContract = Number(order.orderType); // 0=BUY, 1=SELL
                const status = Number(order.status); // 0=ACTIVE, 1=FILLED, 2=CANCELLED
                
                // 获取token信息
                const tokenAddress = order.token;
                const tokenInfo = tokenInfoMap.get(tokenAddress);
                const tokenSymbol = tokenInfo ? tokenInfo.symbol : 'TOKEN';
                
                // 格式化显示数据
                const displayPrice = price / 1e18;
                const displayAmount = amount / (10 ** (tokenInfo ? tokenInfo.decimals : 18));
                const displayFilled = filledAmount / (10 ** (tokenInfo ? tokenInfo.decimals : 18));
                
                // 计算成交百分比
                const filledPercentage = Math.round((filledAmount / amount) * 100);
                
                // 订单类型和状态转换
                const typeStr = orderTypeFromContract === 0 ? '买入' : '卖出';
                let statusStr = '活跃';
                let statusClass = 'badge bg-success';
                if (status === 1) {
                    statusStr = '已成交';
                    statusClass = 'badge bg-primary';
                }
                if (status === 2) {
                    statusStr = '已取消';
                    statusClass = 'badge bg-danger';
                }
                
                const orderElement = document.createElement('div');
                orderElement.className = 'my-order-item';
                orderElement.style.cssText = `
                    background-color: #ffffff;
                    border: 1px solid #e9ecef;
                    border-radius: 10px;
                    padding: 16px;
                    margin-bottom: 12px;
                    box-shadow: 0 2px 4px rgba(0,0,0,0.05);
                    transition: all 0.2s ease;
                `;
                
                orderElement.innerHTML = `
                    <div class="d-flex justify-content-between align-items-start mb-3">
                        <div class="d-flex align-items-center gap-2">
                            <span class="font-weight-bold fs-6 ${typeStr === 'BUY' ? 'text-success' : 'text-danger'}">
                                <i class="fas fa-${typeStr === '买入' ? 'arrow-up' : 'arrow-down'} me-1"></i>${typeStr}
                            </span>
                            <${statusClass}>${statusStr}</${statusClass}>
                        </div>
                        <span class="small text-muted">Order #${orderId}</span>
                    </div>
                    
                    <div class="row mb-3">
                        <div class="col-4">
                            <div class="small text-muted mb-1">价格</div>
                            <div class="font-weight-semibold">${displayPrice.toFixed(2)} BTY</div>
                        </div>
                        <div class="col-4">
                            <div class="small text-muted mb-1">数量</div>
                            <div class="font-weight-semibold">${displayAmount.toFixed(2)} ${tokenSymbol}</div>
                        </div>
                        <div class="col-4">
                            <div class="small text-muted mb-1">已成交</div>
                            <div class="font-weight-semibold">${displayFilled.toFixed(2)} ${tokenSymbol}</div>
                        </div>
                    </div>
                    
                    <div class="mb-3">
                        <div class="small text-muted mb-1">成交进度</div>
                        <div class="progress" style="height: 8px; border-radius: 4px;">
                            <div class="progress-bar ${statusStr === '活跃' ? 'bg-success' : 'bg-primary'}" 
                                 role="progressbar" 
                                 style="width: ${filledPercentage}%;" 
                                 aria-valuenow="${filledPercentage}" 
                                 aria-valuemin="0" 
                                 aria-valuemax="100"></div>
                        </div>
                        <div class="small text-muted text-end mt-1">${filledPercentage}%</div>
                    </div>
                    
                    <div class="d-flex justify-content-between align-items-center">
                        <div class="small text-muted">
                            <i class="fas fa-clock me-1"></i>
                            ${new Date(Number(order.timestamp) * 1000).toLocaleString()}
                        </div>
                        ${statusStr === '活跃' ? `
                            <button class="btn btn-sm btn-outline-danger" onclick="cancelOrder(${orderId})" style="border-radius: 6px; padding: 4px 12px; font-size: 12px;">
                                <i class="fas fa-times-circle me-1"></i> 取消订单
                            </button>
                        ` : ''}
                    </div>
                `;
                ordersContainer.appendChild(orderElement);
            } catch (orderError) {
                console.error('Error processing order:', orderError);
                console.error('Order data:', order);
            }
        }
        
        console.log('My orders populated successfully');
    } catch (error) {
        console.error('Error populating my orders:', error);
        console.error('Error name:', error.name);
        console.error('Error message:', error.message);
        
        // 显示错误信息
        ordersContainer.innerHTML = `<div style="text-align: center; padding: 20px; color: #dc3545;">加载订单失败: ${error.message}</div>`;
    }
}

// 取消订单
window.cancelOrder = async function(orderId) {
    try {
        // 检查是否已连接钱包
        const userAddress = sessionStorage.getItem('userAddress');
        const connectType = sessionStorage.getItem('connectWallet');
        
        if (!userAddress || !connectType) {
            console.warn('User not connected to wallet');
            alert('请先连接钱包');
            return;
        }
        
        alert(`正在取消订单 ${orderId}...`);
        // 调用合约的取消订单方法
        const tx = await blockchainHelper.cancelOrder(orderId);
        await tx.wait();
        alert(`订单 ${orderId} 取消成功!`);
        
        // 刷新订单簿
        // 获取当前选中的代币地址（从搜索框的显示值中提取或使用默认值）
        // 由于我们替换了select元素为搜索框，这里需要调整获取当前代币的方式
        // 简单处理：使用第一个允许的代币
        if (window.allAllowedTokens && window.allAllowedTokens.length > 0) {
            await populateOrderBook(window.allAllowedTokens[0]);
        }
        await populateMyOrders(currentOrderType);
    } catch (error) {
        console.error(`Error cancelling order ${orderId}:`, error);
        alert(`取消订单 ${orderId} 失败: ${error.message}`);
    }
}

// 生成Permit签名
async function generatePermitSignature(signer, tokenAddress, spender, amount, deadline) {
    try {
        console.log('Generating permit signature...');
        
        // 验证必要参数
        if (!signer) {
            throw new Error('Signer is required');
        }
        if (!tokenAddress) {
            throw new Error('Token address is required');
        }
        if (!spender) {
            throw new Error('Spender address is required');
        }
        if (!amount) {
            throw new Error('Amount is required');
        }
        
        let owner;
        try {
            owner = await signer.getAddress();
            // 验证owner地址是否有效
            if (!ethers.isAddress(owner)) {
                console.error('Invalid owner address returned from signer:', owner);
                throw new Error('Invalid owner address');
            }
        } catch (addressError) {
            console.error('Failed to get owner address:', addressError.message);
            throw new Error('Failed to get valid owner address');
        }
        
        console.log('Parameters:', {
            owner,
            tokenAddress,
            spender,
            amount: amount.toString(),
            deadline: deadline.toString()
        });
        
        // 获取签名所需信息
        console.log('Getting token name...');
        let name = 'DefaultToken';
        let nonce = BigInt(0);
        
        try {
            // 先尝试使用简化的ABI获取token name
            const simpleTokenAbi = [
                "function name() external view returns (string memory)"
            ];
            const simpleTokenContract = new ethers.Contract(tokenAddress, simpleTokenAbi, signer);
            
            const nameResult = await simpleTokenContract.name();
            if (nameResult && typeof nameResult === 'string' && nameResult.trim() !== '') {
                name = nameResult;
            }
        } catch (nameError) {
            console.warn('Failed to get token name:', nameError.message);
        }
        
        console.log('Getting token nonce...');
        try {
            // 验证owner地址
            if (!ethers.isAddress(owner)) {
                console.error('Invalid owner address:', owner);
                throw new Error('Invalid owner address');
            }
            
            // 标准化owner地址格式，确保它是checksum格式
            const normalizedOwner = ethers.getAddress(owner);
            console.log('Normalized owner address:', normalizedOwner);
            
            // 确保tokenAddress是有效的
            if (!ethers.isAddress(tokenAddress)) {
                console.error('Invalid token address:', tokenAddress);
                throw new Error('Invalid token address');
            }
            
            // 标准化token地址
            const normalizedTokenAddress = ethers.getAddress(tokenAddress);
            console.log('Normalized token address:', normalizedTokenAddress);
            
            // 创建包含supportsInterface方法的合约实例
            const interfaceCheckAbi = [
                "function supportsInterface(bytes4 interfaceId) external view returns (bool)"
            ];
            
            const interfaceCheckContract = new ethers.Contract(normalizedTokenAddress, interfaceCheckAbi, signer);
            console.log('Created interface check contract instance:', interfaceCheckContract.address);
            
            // ERC20 Permit的接口ID (EIP-2612)
            const ERC20_PERMIT_INTERFACE_ID = "0x6e71edae";
            console.log('Checking if contract supports ERC20 Permit interface:', ERC20_PERMIT_INTERFACE_ID);
            
            // 检查合约是否支持ERC20 Permit
            let isPermitSupported = false;
            try {
                isPermitSupported = await interfaceCheckContract.callStatic.supportsInterface(ERC20_PERMIT_INTERFACE_ID);
                console.log('Contract supports ERC20 Permit:', isPermitSupported);
            } catch (interfaceError) {
                console.warn('Failed to check ERC20 Permit support via supportsInterface:', interfaceError.message);
                console.warn('This is common for older contracts that don\'t implement ERC165');
                // 对于不支持ERC165的合约，我们需要尝试直接调用nonces方法
                isPermitSupported = true; // 假设支持，让后续代码尝试调用
            }
            
            if (isPermitSupported) {
                // 确保tokenContract已经正确初始化，使用完整的ERC20 Permit ABI
                const fullPermitAbi = [
                    "function name() external view returns (string memory)",
                    "function nonces(address owner) external view returns (uint256)",
                    "function DOMAIN_SEPARATOR() external view returns (bytes32)",
                    "function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s) external"
                ];
                
                // 创建完整的ERC20 Permit合约实例
                const fullTokenContract = new ethers.Contract(normalizedTokenAddress, fullPermitAbi, signer);
                console.log('Created full ERC20 Permit token contract instance:', fullTokenContract.address);
                
                // 尝试调用合约的nonces方法获取Permit nonce
                console.log('Calling contract nonces method...');
                console.log('Calling nonces with owner:', normalizedOwner);
                
                // 在ethers.js v6中，直接调用合约方法即可实现只读调用，无需显式使用callStatic
                const nonceResult = await fullTokenContract.nonces(normalizedOwner);
                console.log('Raw nonce result:', nonceResult);
                console.log('Nonce result type:', typeof nonceResult);
                
                // 确保nonceResult是BigInt类型
                if (typeof nonceResult === 'bigint') {
                    nonce = nonceResult;
                    console.log('Valid permit nonce obtained from contract:', nonce.toString());
                } else {
                    console.warn('Nonce result is not a BigInt, converting to BigInt:', nonceResult);
                    // 尝试转换为BigInt
                    nonce = BigInt(nonceResult);
                }
            } else {
                console.warn('Contract does not support ERC20 Permit interface');
                console.warn('Using default permit nonce value 0');
                nonce = BigInt(0);
            }
        } catch (nonceError) {
            console.error('Failed to get permit nonce from contract:', nonceError);
            console.error('Error name:', nonceError.name);
            console.error('Error message:', nonceError.message);
            console.error('Error code:', nonceError.code);
            
            // 详细的错误分析
            if (nonceError.code === 'INVALID_ARGUMENT') {
                console.error('Invalid argument provided to nonces method');
                console.error('Check if all addresses are valid and in correct format');
            } else if (nonceError.code === 'CALL_EXCEPTION') {
                console.error('Contract call exception - this token may not support ERC20 Permit');
                console.error('Or the contract address is incorrect');
            }
            
            // 如果获取失败，使用默认值0
            console.warn('Using default permit nonce value 0 due to error');
            nonce = BigInt(0);
        }
        
        console.log('Getting network chainId...');
        const network = await signer.provider.getNetwork();
        if (!network || !network.chainId) {
            throw new Error('Failed to get network chainId');
        }
        // 将bigint类型的chainId转换为number类型，确保符合Permit要求
        const chainId = Number(network.chainId);
        
        console.log('Permit signature info:', {
            name,
            nonce: nonce.toString(),
            chainId
        });
        
        // 构造域分隔符 - 标准化所有地址
        const domain = {
            name: name,
            version: '1',
            chainId: chainId,
            verifyingContract: ethers.getAddress(tokenAddress) // 确保是checksum格式
        };
        
        // 构造标准ERC20 Permit类型定义
        const types = {
            Permit: [
                { name: 'owner', type: 'address' },
                { name: 'spender', type: 'address' },
                { name: 'value', type: 'uint256' },
                { name: 'nonce', type: 'uint256' },
                { name: 'deadline', type: 'uint256' }
            ]
        };
        
        // 构造Permit数据 - 标准化所有地址
        const permitValue = {
            owner: ethers.getAddress(owner), // 确保是checksum格式
            spender: ethers.getAddress(spender), // 确保是checksum格式
            value: amount,
            nonce: nonce,
            deadline: deadline
        };
        
        // 验证所有参数的有效性 - 确保符合ERC20 Permit要求
        console.log('Validating permit data for ERC20 Permit...');
        
        // 验证domain参数
        if (!domain.name || typeof domain.name !== 'string') {
            throw new Error('Invalid ERC20 Permit domain.name');
        }
        if (!ethers.isAddress(domain.verifyingContract)) {
            throw new Error('Invalid ERC20 Permit domain.verifyingContract address');
        }
        if (typeof domain.chainId !== 'number' || domain.chainId <= 0) {
            console.error('Invalid ERC20 Permit domain.chainId:', domain.chainId);
            throw new Error('Invalid ERC20 Permit domain.chainId');
        }
        
        // 验证permit值
        if (!ethers.isAddress(permitValue.owner)) {
            throw new Error('Invalid ERC20 Permit owner address');
        }
        if (!ethers.isAddress(permitValue.spender)) {
            throw new Error('Invalid ERC20 Permit spender address');
        }
        if (typeof permitValue.value !== 'bigint' || permitValue.value < 0n) {
            throw new Error('Invalid ERC20 Permit value - must be a non-negative BigInt');
        }
        if (typeof permitValue.nonce !== 'bigint') {
            throw new Error('Invalid ERC20 Permit nonce - must be a BigInt');
        }
        if (typeof permitValue.deadline !== 'bigint') {
            throw new Error('Invalid ERC20 Permit deadline - must be a BigInt');
        }
        
        // 打印完整的Permit数据，便于调试
        console.log('Final ERC20 Permit data:');
        console.log('  Domain:', {
            ...domain,
            chainId: domain.chainId.toString()
        });
        console.log('  Types:', types);
        console.log('  Value:', {
            ...permitValue,
            value: permitValue.value.toString(),
            nonce: permitValue.nonce.toString(),
            deadline: permitValue.deadline.toString()
        });
        
        // 生成签名
        console.log('Generating EIP-712 signature...');
        console.log('SignTypedData parameters:');
        console.log('  Domain:', domain);
        console.log('  Types:', types);
        console.log('  Value:', {
            ...permitValue,
            value: permitValue.value.toString(),
            nonce: permitValue.nonce.toString(),
            deadline: permitValue.deadline.toString()
        });
        
        let signature;
        try {
            signature = await signer.signTypedData(domain, types, permitValue);
            if (!signature || typeof signature !== 'string' || signature.length === 0) {
                throw new Error('Failed to generate signature');
            }
            console.log('Generated permit signature:', signature);
            
            // 验证签名格式
            if (!signature.startsWith('0x')) {
                throw new Error('Signature must start with 0x');
            }
            
            // 解析签名为v, r, s
            console.log('Parsing signature...');
            const sig = ethers.Signature.from(signature);
            console.log('Parsed signature:', {
                v: sig.v,
                r: sig.r,
                s: sig.s
            });
            
            // 验证解析结果
            if (!sig.r || !sig.s || sig.v === undefined) {
                throw new Error('Failed to parse signature components');
            }
            
            // 组合成bytes数组
            console.log('Combining permit data...');
            const vHex = ethers.toBeHex(sig.v, 1);
            console.log('vHex:', vHex);
            console.log('r:', sig.r);
            console.log('s:', sig.s);
            
            // 确保所有组件都是有效的BytesLike值
            if (!ethers.isBytesLike(sig.r) || !ethers.isBytesLike(sig.s)) {
                throw new Error('Invalid signature components - not BytesLike');
            }
            
            // 注意：签名组件的顺序非常重要
            // 合约期望的顺序是 r + s + v
            // 这与 generatePermit.js 脚本中使用的顺序一致
            const permitData = ethers.concat([
                sig.r,
                sig.s,
                vHex
            ]);
            
            console.log('Final permit data:', permitData);
            return permitData;
        } catch (signError) {
            console.error('Error in signTypedData or signature processing:', signError);
            console.error('Sign error details:', {
                name: signError.name,
                message: signError.message,
                code: signError.code,
                stack: signError.stack
            });
            throw signError;
        }
    } catch (error) {
        console.error('Error generating permit signature:', error);
        console.error('Error details:', {
            name: error.name,
            message: error.message,
            code: error.code,
            stack: error.stack
        });
        throw error;
    }
}

// 填充订单（按订单ID成交）
window.fillOrder = async function(orderId, tokenAddress, orderType, maxOrderAmount) {
    try {
        // 检查是否已连接钱包
        const userAddress = sessionStorage.getItem('userAddress');
        const connectType = sessionStorage.getItem('connectWallet');
        
        if (!userAddress || !connectType) {
            console.warn('User not connected to wallet');
            alert('Please connect your wallet first');
            return;
        }
        
        console.log('User is connected:', {
            address: userAddress,
            type: connectType
        });
        
        // 如果没有提供最大可交易数量，设置默认值
        if (!maxOrderAmount) {
            maxOrderAmount = 100; // 默认值，实际应从合约获取
        }
        
        // 显示数量输入模态框
                const amount = await showFillOrderModal(orderId, orderType, maxOrderAmount);
                if (!amount) return; // 用户取消
        
        // 将数量转换为合约需要的格式（乘以1e18）
        const amountInWei = (amount * 1e18).toString();
        
        // 尝试生成Permit签名
        let permit = "0x";
        
        // 只有吃买单（orderType为'buy'）时才需要尝试生成permit，吃卖单（orderType为'sell'）时permit传空值
        // 吃buy单：用户卖出代币，需要授权或permit
        // 吃sell单：用户买入代币，不需要permit
        if (orderType === 'buy') {
            try {
                // 获取OrderBook合约地址
                const orderBookAddress = import.meta.env.VITE_ORDERBOOK_CONTRACT_ADDRESS;
                if (!orderBookAddress) {
                    console.warn('No ORDERBOOK_CONTRACT_ADDRESS found in environment variables');
                    throw new Error('Missing contract address');
                }
                console.log('OrderBook contract address:', orderBookAddress);
                
                // 检查window.ethereum是否可用
                if (!window.ethereum) {
                    console.warn('window.ethereum is not available');
                    throw new Error('Ethereum provider not available');
                }
                
                // 获取signer
                const provider = new ethers.BrowserProvider(window.ethereum);
                console.log('Permit check provider:', provider);
                console.log('Provider type:', typeof provider);
                console.log('Provider has getSigner:', typeof provider.getSigner === 'function');
                
                const signer = await provider.getSigner();
                console.log('Signer:', signer);
                if (!signer) {
                    console.warn('Failed to get signer');
                    throw new Error('Signer not available');
                }
                
                // 验证tokenAddress格式
                if (!ethers.isAddress(tokenAddress)) {
                    console.warn('Invalid token address format:', tokenAddress);
                    throw new Error('Invalid token address');
                }
                
                // 验证orderBookAddress格式
                if (!ethers.isAddress(orderBookAddress)) {
                    console.warn('Invalid orderBook address format:', orderBookAddress);
                    throw new Error('Invalid orderBook address');
                }
                
                // 解析amount
                const parsedAmount = ethers.parseUnits(amount.toString(), 18);
                if (parsedAmount === BigInt(0)) {
                    console.warn('Parsed amount is zero');
                    throw new Error('Invalid amount');
                }
                
                // 优先从tokenInfoMap中读取Permit支持状态
                let isPermitSupported = false;
                if (tokenInfoMap.has(tokenAddress)) {
                    const tokenInfo = tokenInfoMap.get(tokenAddress);
                    isPermitSupported = tokenInfo.isPermitSupported || false;
                    console.log('Token Permit support from cache:', isPermitSupported);
                } else {
                    // 如果map中没有，直接尝试调用nonces方法（Permit核心方法）
                    try {
                        // 创建包含nonces方法的合约实例
                        const permitCheckContract = new ethers.Contract(tokenAddress, ["function nonces(address owner) external view returns (uint256)"], provider);
                        // 尝试调用nonces方法，如果成功则说明支持Permit
                        await permitCheckContract.nonces(await signer.getAddress());
                        isPermitSupported = true;
                        console.log('Token supports ERC20 Permit: true (nonces method call succeeded)');
                    } catch (e) {
                        console.warn('Token does not support ERC20 Permit (nonces method call failed):', e.message);
                        console.warn('Permit check error details:', {
                            message: e.message,
                            name: e.name,
                            code: e.code,
                            stack: e.stack
                        });
                        isPermitSupported = false;
                    }
                }
                
                if (isPermitSupported) {
                    // 生成Permit签名
                    console.log('Calling generatePermitSignature...');
                    permit = await generatePermitSignature(
                        signer,
                        tokenAddress,
                        orderBookAddress,
                        parsedAmount,
                        ethers.MaxUint256
                    );
                    
                    // 验证生成的permit
                    if (!permit || permit === "0x") {
                        console.warn('Generated permit is empty:', permit);
                        permit = "0x";
                    } else if (permit.length !== 132) {
                        // 132 characters = 0x prefix + 65 bytes * 2 hex chars per byte
                        console.warn('Generated permit has invalid length. Expected 132, got', permit.length, ':', permit);
                        permit = "0x";
                    } else {
                        console.log('Generated valid permit signature:', permit);
                    }
                } else {
                    console.log('Token does not support ERC20 Permit, skipping permit generation');
                    permit = "0x";
                }
            } catch (permitError) {
                console.warn('Failed to generate permit signature, falling back to regular approval:');
                console.warn('Error type:', permitError.name);
                console.warn('Error message:', permitError.message);
                if (permitError.code) {
                    console.warn('Error code:', permitError.code);
                }
                if (permitError.stack) {
                    console.warn('Error stack:', permitError.stack);
                }
                permit = "0x";
            }
        } else {
            console.log(`Order type is ${orderType} (吃卖单), skipping permit generation`);
            permit = "0x"; // 吃卖单时permit传空值
        }
        
        console.log('Final permit value:', permit);
        console.log('Permit length:', permit.length);
        
        // 调用合约的填充订单方法
        console.log(`Filling order ${orderId} with amount ${amountInWei}, permit: ${permit}`);
        const tx = await blockchainHelper.fillOrder(orderId, amountInWei, permit);
        await tx.wait();
        
        // 交易记录由OrderFilled事件监听器处理，避免重复记录
        console.log('Transaction completed successfully, trade record will be added by event listener');
        
        alert(`订单 ${orderId} 成交成功!`);
        
        // 刷新订单簿
        // 获取当前展示的token地址，确保更新当前页面的买卖单列表
        let currentDisplayToken = localStorage.getItem('lastSelectedToken');
        if (!currentDisplayToken && window.allAllowedTokens && window.allAllowedTokens.length > 0) {
            currentDisplayToken = window.allAllowedTokens[0];
        }
        await populateOrderBook(currentDisplayToken || tokenAddress);
        await populateMyOrders(currentOrderType);
        populateTradeHistory();
    } catch (error) {
        console.error(`Error filling order ${orderId}:`, error);
        alert(`成交订单 ${orderId} 失败: ${error.message}`);
    } finally {
        // 确保交易历史总是刷新，无论交易是否成功
        populateTradeHistory();
    }
}

// 显示填充订单的模态框，让用户输入数量
async function showFillOrderModal(orderId, orderType, maxOrderAmount) {
    return new Promise((resolve, reject) => {
        // 创建模态框元素
        const modalHTML = `
            <div id="fillOrderModal" class="modal fade" tabindex="-1" role="dialog" aria-labelledby="fillOrderModalLabel" aria-modal="true">
                <div class="modal-dialog" role="document">
                    <div class="modal-content">
                        <div class="modal-header">
                            <h5 class="modal-title" id="fillOrderModalLabel">成交订单 ${orderId}</h5>
                            <button type="button" class="close" data-dismiss="modal" aria-label="关闭">
                                <span aria-hidden="true">&times;</span>
                            </button>
                        </div>
                        <div class="modal-body">
                            <!-- 数量输入框 -->
                            <div class="form-group">
                                <label for="fillAmount">数量 (最大: ${maxOrderAmount.toFixed(2)})</label>
                                <input type="number" class="form-control" id="fillAmount" placeholder="0.00" min="0" step="0.01" value="0" max="${maxOrderAmount}">
                            </div>
                            
                            <!-- 滑动百分条 -->
                            <div class="form-group" style="width: 100%;">
                                <input type="range" class="form-control-range" id="fillPercentage" min="0" max="100" step="5" value="0" style="width: 100%;">
                                <div class="d-flex justify-content-between small text-muted">
                                    <span>0%</span>
                                    <span>25%</span>
                                    <span>50%</span>
                                    <span>75%</span>
                                    <span>100%</span>
                                </div>
                                <div class="text-center small text-muted" id="percentageValue">0%</div>
                            </div>
                        </div>
                        <div class="modal-footer">
                            <button type="button" class="btn btn-secondary" data-dismiss="modal">取消</button>
                            <button type="button" class="btn btn-primary" id="confirmFillOrder">确认</button>
                        </div>
                    </div>
                </div>
            </div>
        `;
        
        // 添加模态框到DOM
        const modalElement = document.createElement('div');
        modalElement.innerHTML = modalHTML;
        document.body.appendChild(modalElement);
        
        // 显示模态框
        const modal = $('#fillOrderModal');
        modal.modal('show');
        
        // 滑动百分条事件处理
        const percentageSlider = document.getElementById('fillPercentage');
        const percentageValue = document.getElementById('percentageValue');
        const amountInput = document.getElementById('fillAmount');
        
        // 百分条移动时，更新金额
        percentageSlider.addEventListener('input', function() {
            const percentage = parseInt(this.value);
            percentageValue.textContent = `${percentage}%`;
            
            // 根据百分比计算并更新金额：交易数量 = 百分比 * 最大交易数量 / 100
            const calculatedAmount = (percentage * maxOrderAmount / 100).toFixed(2);
            amountInput.value = calculatedAmount;
        });
        
        // 数量输入框事件处理
        amountInput.addEventListener('input', function() {
            // 输入数量时，自动调整百分条
            const amount = parseFloat(this.value);
            if (!isNaN(amount) && amount > 0 && amount <= maxOrderAmount) {
                // 根据金额计算百分比：百分比 = (交易数量 / 最大交易数量) * 100
                const percentage = Math.round((amount / maxOrderAmount) * 100);
                percentageSlider.value = Math.max(0, Math.min(100, percentage));
                percentageValue.textContent = `${percentage}%`;
            } else if (amount === 0) {
                percentageValue.textContent = '0%';
                percentageSlider.value = 0;
            } else {
                // 金额超出最大交易数量，重置为最大值
                amountInput.value = maxOrderAmount.toFixed(2);
                percentageSlider.value = 100;
                percentageValue.textContent = '100%';
            }
        });
        
        // 取消按钮事件处理
        $('.btn-secondary', modal).on('click', function() {
            modal.modal('hide');
        });
        
        // 确认按钮事件
        $('#confirmFillOrder').on('click', function() {
            const amount = parseFloat(amountInput.value);
            
            // 验证输入
            if (isNaN(amount) || amount <= 0) {
                alert('请输入有效的数量');
                return;
            }
            
            // 保存结果，准备关闭模态框
            const resultAmount = amount;
            
            // 解绑之前的hidden事件，避免冲突
            modal.off('hidden.bs.modal');
            
            // 隐藏模态框
            modal.modal('hide');
            
            // 移除模态框并返回结果
            modal.on('hidden.bs.modal', function() {
                modalElement.remove();
                resolve(resultAmount);
            });
        });
        
        // 取消按钮或关闭模态框事件
        modal.on('hidden.bs.modal', function() {
            modalElement.remove();
            resolve(null);
        });
        
        // 关闭按钮事件
        $('.close', modal).on('click', function() {
            modal.modal('hide');
        });
        
        // 点击模态框外部关闭
        modal.on('click', function(e) {
            if ($(e.target).hasClass('modal')) {
                modal.modal('hide');
            }
        });
    });
}

// 移除按价格创建订单的代码，改为按订单ID成交

// 测试：手动添加交易记录到本地缓存
function addTestTrade() {
    const testTrade = {
        time: new Date().toLocaleTimeString(),
        price: '0.0001',
        amount: '10.00',
        type: '买入',
        orderId: 'test-001',
        token: '0x55d398326f99059fF775485246999027B3197955',
        timestamp: Math.floor(Date.now() / 1000)
    };
    addTradeToHistory(testTrade);
    populateTradeHistory();
    console.log('测试交易记录已添加到本地缓存');
}

// 初始化页面
async function initPage() {
    // 填充交易历史和我的订单
    populateTradeHistory();
    populateMyOrders();
    
    // 添加测试按钮（仅用于开发测试）
    if (import.meta.env.DEV) {
        console.log('开发模式：可使用 addTestTrade() 函数添加测试交易记录');
    }
}

// 启动订单簿事件监听
async function startOrderBookEventListener() {
    // 检查是否已经启动过事件监听器，如果是则直接返回
    if (orderBookEventListenerStarted) {
        console.log('Order book event listener already started, skipping...');
        return;
    }
    
    console.log('Starting order book event listener...');
    try {
        // 获取订单簿合约实例，使用node provider而不是signer，确保事件监听器稳定工作
        const contract = await blockchainHelper.getOrderBookContract(false);
        
        // 监听订单创建事件
        contract.on('OrderCreated', async (orderId, maker, token, orderType, price, amount, timestamp) => {
            console.log('OrderCreated event received:', {
                orderId: orderId.toString(),
                maker,
                token,
                orderType,
                price: price.toString(),
                amount: amount.toString(),
                timestamp: timestamp.toString()
            });
            
            // 1. 获取当前页面展示的token地址
            let currentTokenAddress = localStorage.getItem('lastSelectedToken');
            if (!currentTokenAddress && window.allAllowedTokens && window.allAllowedTokens.length > 0) {
                currentTokenAddress = window.allAllowedTokens[0];
            }
            
            console.log('Current displayed token:', currentTokenAddress);
            console.log('Event token:', token);
            
            // 2. 总是更新"我的订单"列表（用户自己的订单）
            console.log('Updating my orders list...');
            await populateMyOrders(currentOrderType);
            
            // 3. 只有当事件token与当前展示token匹配时，才更新订单簿
            if (currentTokenAddress && token.toLowerCase() === currentTokenAddress.toLowerCase()) {
                console.log('Token match, updating order book...');
                await populateOrderBook(currentTokenAddress);
            }
            
            // 4. 显示通知
            alert(`订单 #${orderId} 创建成功！`);
        });
        
        // 监听订单填充事件
        contract.on('OrderFilled', async (orderId, taker, fillAmount, remainingAmount, timestamp) => {
            console.log('OrderFilled event received:', {
                orderId: orderId.toString(),
                taker,
                fillAmount: fillAmount.toString(),
                remainingAmount: remainingAmount.toString(),
                timestamp: timestamp.toString()
            });
            
            // 获取当前页面展示的token地址
            let currentTokenAddress = localStorage.getItem('lastSelectedToken');
            if (!currentTokenAddress && window.allAllowedTokens && window.allAllowedTokens.length > 0) {
                currentTokenAddress = window.allAllowedTokens[0];
            }
            
            // 保存交易记录到本地缓存的逻辑，确保总是执行
            let tradeRecord = null;
            let tokenAddress = null;
            
            try {
                const orderContract = await blockchainHelper.getOrderBookContract(false);
                const order = await orderContract.orders(orderId);
                
                // 获取token信息
                tokenAddress = order.token;
                const tokenInfo = tokenInfoMap.get(tokenAddress);
                
                // 转换BigInt为普通数字
                const price = Number(order.price); // 价格是1 token 需要多少 wei 的 ETH (合约返回的是乘以1e18后的价格)
                const filledAmount = Number(fillAmount); // 填充的数量是 wei 单位的 token 数量
                const orderTypeFromContract = Number(order.orderType); // 0=BUY, 1=SELL
                
                // 格式化显示数据
                const displayPrice = (price / 1e18).toFixed(4); // 价格除以1e18显示
                const displayAmount = (filledAmount / (10 ** (tokenInfo ? tokenInfo.decimals : 18))).toFixed(2); // 考虑token的decimals
                const typeStr = orderTypeFromContract === 0 ? '买入' : '卖出'; // 转换为中文显示
                
                // 格式化时间
                const date = new Date(Number(timestamp) * 1000);
                const formattedTime = date.toLocaleTimeString(); // 格式：HH:MM:SS
                
                // 创建交易记录对象
                tradeRecord = {
                    time: formattedTime,
                    price: displayPrice,
                    amount: displayAmount,
                    type: typeStr,
                    orderId: orderId.toString(),
                    token: tokenAddress,
                    timestamp: Number(timestamp)
                };
            } catch (error) {
                console.error('Error getting order details for OrderFilled:', error);
                
                // 如果获取订单详情失败，使用事件提供的基本信息创建简化的交易记录
                const date = new Date(Number(timestamp) * 1000);
                const formattedTime = date.toLocaleTimeString(); // 格式：HH:MM:SS
                
                tradeRecord = {
                    time: formattedTime,
                    price: '0.0000', // 无法获取价格，使用默认值
                    amount: '0.00', // 无法获取数量，使用默认值
                    type: '买入', // 无法获取类型，使用默认值
                    orderId: orderId.toString(),
                    token: 'unknown', // 无法获取token，使用默认值
                    timestamp: Number(timestamp)
                };
            }
            
            // 确保交易记录被保存，无论是否获取订单详情成功
            try {
                console.log('Attempting to save trade record:', tradeRecord);
                addTradeToHistory(tradeRecord);
                console.log('Trade record saved successfully:', tradeRecord);
            } catch (saveError) {
                console.error('Error saving trade record:', saveError);
                console.error('Error stack:', saveError.stack);
            }
            
            // 更新"我的订单"和交易历史
            await populateMyOrders(currentOrderType);
            populateTradeHistory();
            
            // 如果订单token与当前展示token匹配，更新订单簿
            if (currentTokenAddress && (tokenAddress === currentTokenAddress || tokenAddress === undefined)) {
                await populateOrderBook(currentTokenAddress);
            }
        });
        
        // 监听订单取消事件
        contract.on('OrderCancelled', async (orderId, maker, refundedAmount, timestamp) => {
            console.log('OrderCancelled event received:', {
                orderId: orderId.toString(),
                maker,
                refundedAmount: refundedAmount.toString(),
                timestamp: timestamp.toString()
            });
            
            // 获取当前页面展示的token地址
            let currentTokenAddress = localStorage.getItem('lastSelectedToken');
            if (!currentTokenAddress && window.allAllowedTokens && window.allAllowedTokens.length > 0) {
                currentTokenAddress = window.allAllowedTokens[0];
            }
            
            // 获取订单详情，判断token是否匹配
            try {
                const orderContract = await blockchainHelper.getOrderBookContract(false);
                const order = await orderContract.orders(orderId);
                
                // 更新"我的订单"
                await populateMyOrders(currentOrderType);
                
                // 如果订单token与当前展示token匹配，更新订单簿
                if (currentTokenAddress && order.token.toLowerCase() === currentTokenAddress.toLowerCase()) {
                    await populateOrderBook(currentTokenAddress);
                }
            } catch (error) {
                console.error('Error getting order details for OrderCancelled:', error);
                // 出错时保守更新
                await populateMyOrders(currentOrderType);
                if (currentTokenAddress) {
                    await populateOrderBook(currentTokenAddress);
                }
            }
        });
        
        // 所有事件监听器都成功注册后，才标记为已启动
        orderBookEventListenerStarted = true;
        console.log('Order book event listener started successfully');
    } catch (error) {
        console.error('Failed to start order book event listener:', error);
        console.error('Error name:', error.name);
        console.error('Error message:', error.message);
        // 出错时重置标记，以便下次调用可以重新尝试
        orderBookEventListenerStarted = false;
    }
}

// 保存当前选中的订单类型
let currentOrderType = localStorage.getItem('currentOrderType') || 'BUY';

// 切换订单类型标签
async function switchOrderType(orderType) {
    console.log('Switching order type to:', orderType);
    
    // 更新当前订单类型
    currentOrderType = orderType;
    localStorage.setItem('currentOrderType', orderType);
    
    // 更新标签激活状态
    document.getElementById('buy-orders-tab').classList.remove('active');
    document.getElementById('sell-orders-tab').classList.remove('active');
    
    if (orderType === 'BUY') {
        document.getElementById('buy-orders-tab').classList.add('active');
    } else if (orderType === 'SELL') {
        document.getElementById('sell-orders-tab').classList.add('active');
    }
    
    // 获取并显示对应类型的订单
    await populateMyOrders(orderType);
}

// 将switchOrderType函数暴露到全局作用域，以便HTML onclick属性可以访问
window.switchOrderType = switchOrderType;



// 订单创建相关功能
let currentTokenAddress = localStorage.getItem('currentTokenAddress');

// 初始化订单创建模态框
function initCreateOrderModal() {
    // 监听创建订单按钮
    const createOrderBtn = document.getElementById('create_order_btn');
    if (createOrderBtn) {
        createOrderBtn.addEventListener('click', function() {
            // 默认订单类型为买单
            document.getElementById('order_type_buy').checked = true;
            document.getElementById('create_order_modal_title').textContent = '创建买单';
            updateTokenInfoInModal();
        });
    }
    
    // 监听订单类型变化
    const orderTypeRadios = document.querySelectorAll('input[name="order_type"]');
    orderTypeRadios.forEach(radio => {
        radio.addEventListener('change', function() {
            if (this.value === 'BUY') {
                document.getElementById('create_order_modal_title').textContent = '创建买单';
            } else {
                document.getElementById('create_order_modal_title').textContent = '创建卖单';
            }
        });
    });
    
    // 初始化代币选择事件监听
    initTokenSelectListener();
    
    // 监听价格和数量输入，实时计算总金额
    const orderPriceInput = document.getElementById('order_price');
    const orderAmountInput = document.getElementById('order_amount');
    const totalAmountInput = document.getElementById('total_amount');
    
    function updateTotalAmount() {
        const price = parseFloat(orderPriceInput.value) || 0;
        const amount = parseFloat(orderAmountInput.value) || 0;
        const total = (price * amount).toFixed(8);
        totalAmountInput.value = total;
    }
    
    if (orderPriceInput) {
        orderPriceInput.addEventListener('input', updateTotalAmount);
    }
    
    if (orderAmountInput) {
        orderAmountInput.addEventListener('input', updateTotalAmount);
    }
    
    // 监听提交订单按钮
    const submitOrderBtn = document.getElementById('submit_order_btn');
    if (submitOrderBtn) {
        submitOrderBtn.addEventListener('click', async function() {
            await submitOrder();
        });
    }
}

// 填充代币选择列表
function populateTokenSelect() {
    const tokenSelect = document.getElementById('token_select');
    if (!tokenSelect) return;
    
    // 清空现有选项
    tokenSelect.innerHTML = '';
    
    // 添加默认提示选项
    const defaultOption = document.createElement('option');
    defaultOption.value = '';
    defaultOption.textContent = '请选择代币';
    defaultOption.disabled = true;
    defaultOption.selected = true;
    tokenSelect.appendChild(defaultOption);
    
    // 动态添加代币选项
    tokenInfoMap.forEach((tokenInfo, address) => {
        const option = document.createElement('option');
        option.value = address;
        option.textContent = `${tokenInfo.symbol} (${tokenInfo.name})`;
        tokenSelect.appendChild(option);
    });
    
    // 如果有当前选中的代币，设置为默认选项
    if (currentTokenAddress && tokenInfoMap.has(currentTokenAddress)) {
        tokenSelect.value = currentTokenAddress;
        updateTokenInfoOnSelect(currentTokenAddress);
    }
}


// 更新模态框中的代币信息
function updateTokenInfoInModal() {
    populateTokenSelect();
    
    // 如果有当前选中的代币，设置为默认选项
    if (currentTokenAddress && tokenInfoMap.has(currentTokenAddress)) {
        const tokenSelect = document.getElementById('token_select');
        if (tokenSelect) {
            tokenSelect.value = currentTokenAddress;
            updateTokenInfoOnSelect(currentTokenAddress);
        }
    } else {
        // 重置token_address输入框为空
        document.getElementById('token_address').value = '';
    }
}

// 当选择代币时更新相关信息
function updateTokenInfoOnSelect(tokenAddress) {
    if (tokenAddress && tokenInfoMap.has(tokenAddress)) {
        const tokenInfo = tokenInfoMap.get(tokenAddress);
        document.getElementById('token_address').value = tokenAddress;
        document.getElementById('token_symbol_amount').textContent = tokenInfo.symbol;
    }
}

// 初始化代币选择事件监听
function initTokenSelectListener() {
    const tokenSelect = document.getElementById('token_select');
    if (tokenSelect) {
        tokenSelect.addEventListener('change', function() {
            const selectedToken = this.value;
            updateTokenInfoOnSelect(selectedToken);
        });
    }
}

// 防止重复提交的标志位
let isSubmittingOrder = false;

// 提交订单
async function submitOrder() {
    // 检查是否正在提交订单
    if (isSubmittingOrder) {
        alert('订单正在提交中，请稍候...');
        return;
    }
    
    // 设置提交标志位
    isSubmittingOrder = true;
    
    // 获取表单数据
    const orderType = document.querySelector('input[name="order_type"]:checked').value;
    const tokenAddress = document.getElementById('token_address').value;
    // 将价格保留4位小数处理
    const price = parseFloat(parseFloat(document.getElementById('order_price').value).toFixed(4));
    const amount = parseFloat(document.getElementById('order_amount').value);
    
    // 验证表单数据
    if (!tokenAddress) {
        alert('请选择交易代币');
        isSubmittingOrder = false;
        return;
    }
    
    if (isNaN(price) || price <= 0) {
        alert('请输入有效的价格');
        isSubmittingOrder = false;
        return;
    }
    
    if (isNaN(amount) || amount <= 0) {
        alert('请输入有效的数量');
        isSubmittingOrder = false;
        return;
    }
    
    try {
        // 确保钱包已连接
        const userAddress = sessionStorage.getItem('userAddress');
        if (!userAddress) {
            alert('请先连接钱包');
            return;
        }
        
        // 获取订单簿合约实例
        const orderContract = await blockchainHelper.getOrderBookContract(true);
        
        let transaction;
        if (orderType === 'BUY') {
            // 创建买单
            // 计算所需ETH
            const tokenInfo = tokenInfoMap.get(tokenAddress);
            
            // 计算总ETH金额：price * amount (使用精确计算避免浮点数精度问题)
            // 先将price和amount转换为BigInt进行精确计算
            const priceBigInt = ethers.parseUnits(price.toString(), 18);
            const amountBigInt = ethers.parseUnits(amount.toString(), tokenInfo.decimals);
            // 计算总价：(priceBigInt * amountBigInt) / 10^tokenInfo.decimals
            // 因为priceBigInt已经是18位小数，amountBigInt是tokenInfo.decimals位小数
            // 所以结果需要除以10^tokenInfo.decimals来得到正确的ETH金额
            const requiredETHBigInt = (priceBigInt * amountBigInt) / BigInt(Math.pow(10, tokenInfo.decimals));
            // 转换为ETH字符串
            const requiredETHStr = ethers.formatEther(requiredETHBigInt);
            
            // 调用createBuyOrder函数
            // 将科学计数法转换为普通十进制字符串
            const priceStr = price.toString(); // price已经是4位小数，直接转换为字符串
            const amountStr = parseFloat(amount).toFixed(tokenInfo.decimals);
            
            // 转换为合约所需的BigInt格式
            const parsedPrice = ethers.parseUnits(priceStr, 18);
            const parsedAmount = ethers.parseUnits(amountStr, tokenInfo.decimals);
            // 直接使用精确计算得到的BigInt值，避免字符串转换导致的精度损失
            const parsedETH = requiredETHBigInt;
            
            // 在调用合约前打印交易参数
            console.log('Buy order transaction parameters (before call):', {
                tokenAddress,
                originalPrice: document.getElementById('order_price').value,
                formattedPrice: price,
                priceStr: priceStr,
                amount: amount,
                amountStr: amountStr,
                requiredETHStr: requiredETHStr,
                // 打印传入合约的实际参数
                contractParams: {
                    token: tokenAddress,
                    price: parsedPrice,
                    amount: parsedAmount,
                    value: parsedETH
                }
            });
            
            transaction = await orderContract.createBuyOrder(
                tokenAddress,
                parsedPrice,
                parsedAmount,
                { value: parsedETH }
            );
            console.log('Buy order transaction successful:', {
                transactionHash: transaction.hash
            });
        } else {
            // 创建卖单
            // 检查代币余额
            const tokenInfo = tokenInfoMap.get(tokenAddress);
            
            // 使用完整的ERC20 ABI，确保包含approve方法
            const erc20FullAbi = [
                "function symbol() external view returns (string memory)",
                "function name() external view returns (string memory)",
                "function decimals() external view returns (uint8)",
                "function balanceOf(address owner) external view returns (uint256)",
                "function transfer(address to, uint256 value) external returns (bool)",
                "function approve(address spender, uint256 value) external returns (bool)",
                "function allowance(address owner, address spender) external view returns (uint256)"
            ];
            
            const tokenContract = new ethers.Contract(
                tokenAddress,
                erc20FullAbi,
                blockchainHelper.signer
            );
            
            const balance = await tokenContract.balanceOf(userAddress);
            const requiredAmount = ethers.parseUnits(amount.toString(), tokenInfo.decimals);
            
            if (balance < requiredAmount) {
                alert('代币余额不足');
                return;
            }
            
            // 检查授权或生成permit
            let permitData = '0x';
            
            // 尝试使用permit机制（仅当token支持permit时）
            if (tokenInfo.isPermitSupported) {
                try {
                    permitData = await generatePermitSignature(
                        blockchainHelper.signer,
                        tokenAddress,
                        ORDERBOOK_CONTRACT_ADDRESS,
                        requiredAmount,
                        ethers.MaxUint256
                    );
                } catch (permitError) {
                    console.log('Failed to generate permit, checking allowance:', permitError);
                    
                    // 检查授权
                    const allowance = await tokenContract.allowance(userAddress, ORDERBOOK_CONTRACT_ADDRESS);
                    if (allowance < requiredAmount) {
                        console.log('Allowance insufficient, requesting approval...');
                        // 自动发起授权操作，设置最大额度
                        try {
                            alert('授权不足，正在自动发起授权操作...');
                            const approveTx = await tokenContract.approve(ORDERBOOK_CONTRACT_ADDRESS, ethers.MaxUint256);
                            console.log('Approval transaction submitted:', approveTx.hash);
                            // 等待授权交易完成
                            const receipt = await approveTx.wait();
                            console.log('Approval transaction completed:', receipt);
                            alert('授权成功！');
                        } catch (approveError) {
                            console.error('Error requesting approval:', approveError);
                            alert('授权失败，请重试');
                            return;
                        }
                    }
                }
            } else {
                console.log('Token does not support ERC20 Permit, checking allowance directly');
                
                // 检查授权
                const allowance = await tokenContract.allowance(userAddress, ORDERBOOK_CONTRACT_ADDRESS);
                if (allowance < requiredAmount) {
                    console.log('Allowance insufficient, requesting approval...');
                    // 自动发起授权操作，设置最大额度
                    try {
                        alert('授权不足，正在自动发起授权操作...');
                        const approveTx = await tokenContract.approve(ORDERBOOK_CONTRACT_ADDRESS, ethers.MaxUint256);
                        console.log('Approval transaction submitted:', approveTx.hash);
                        // 等待授权交易完成
                        const receipt = await approveTx.wait();
                        console.log('Approval transaction completed:', receipt);
                        alert('授权成功！');
                    } catch (approveError) {
                        console.error('Error requesting approval:', approveError);
                        alert('授权失败，请重试');
                        return;
                    }
                }
            }
            
            // 调用createSellOrder函数
            // 将科学计数法转换为普通十进制字符串
            const priceStr = price.toString(); // price已经是4位小数，直接转换为字符串
            const amountStr = parseFloat(amount).toFixed(tokenInfo.decimals);
            
            // 转换为合约所需的BigInt格式
            const parsedPrice = ethers.parseUnits(priceStr, 18);
            const parsedAmount = ethers.parseUnits(amountStr, tokenInfo.decimals);
            
            // 在调用合约前打印交易参数
            console.log('Sell order transaction parameters (before call):', {
                tokenAddress,
                originalPrice: document.getElementById('order_price').value,
                formattedPrice: price,
                priceStr: priceStr,
                amount: amount,
                amountStr: amountStr,
                permitData: permitData,
                // 打印传入合约的实际参数
                contractParams: {
                    token: tokenAddress,
                    price: parsedPrice,
                    amount: parsedAmount,
                    permitData: permitData
                }
            });
            
            transaction = await orderContract.createSellOrder(
                tokenAddress,
                parsedPrice,
                parsedAmount,
                permitData
            );
            console.log('Sell order transaction successful:', {
                transactionHash: transaction.hash
            });
        }
        
        // 立即关闭模态框，不需要等待交易确认
        try {
            // 尝试使用Bootstrap 5的Modal方法关闭
            const createOrderModal = bootstrap.Modal.getInstance(document.getElementById('create_order_modal'));
            if (createOrderModal) {
                createOrderModal.hide();
            } else {
                // 如果实例不存在，创建新实例并关闭
                const newModal = new bootstrap.Modal(document.getElementById('create_order_modal'));
                newModal.hide();
            }
        } catch (error) {
            console.error('Failed to close modal using Bootstrap:', error);
            // 降级方案：直接隐藏模态框
            const modalElement = document.getElementById('create_order_modal');
            if (modalElement) {
                modalElement.style.display = 'none';
                // 移除模态框背景
                const modalBackdrop = document.querySelector('.modal-backdrop');
                if (modalBackdrop) {
                    modalBackdrop.remove();
                }
                // 移除body的modal-open类
                document.body.classList.remove('modal-open');
            }
        }
        
        // 等待交易确认
        await transaction.wait();
        alert('订单创建成功');
        
        // 刷新订单簿和我的订单
        // 使用当前订单的tokenAddress作为备选，确保populateOrderBook有有效的地址
        const refreshTokenAddress = currentTokenAddress || tokenAddress;
        await populateOrderBook(refreshTokenAddress);
        await populateMyOrders(currentOrderType);
        populateTradeHistory();
    
    } catch (error) {
        console.error('Failed to create order:', error);
        alert('订单创建失败: ' + error.message);
    } finally {
        // 重置提交标志位，允许再次提交
        isSubmittingOrder = false;
        // 确保交易历史总是刷新，无论交易是否成功
        populateTradeHistory();
    }
}

// 初始化添加代币模态框
function initAddTokenModal() {
    // 设置下拉菜单宽度与按钮一致
    const managementDropdown = document.getElementById('managementDropdown');
    const dropdownMenu = document.querySelector('#managementDropdown + .dropdown-menu');
    
    if (managementDropdown && dropdownMenu) {
        // 监听下拉菜单显示事件，动态设置宽度
        managementDropdown.addEventListener('show.bs.dropdown', function() {
            const buttonWidth = managementDropdown.offsetWidth;
            dropdownMenu.style.width = buttonWidth + 'px';
        });
    }
    
    // 当下拉菜单项被点击时，关闭下拉菜单
    const addTokenDropdownItem = document.querySelector('[data-bs-target="#add_token_modal"]');
    if (addTokenDropdownItem) {
        addTokenDropdownItem.addEventListener('click', function() {
            // 关闭下拉菜单
            const dropdown = bootstrap.Dropdown.getInstance(document.getElementById('managementDropdown'));
            if (dropdown) {
                dropdown.hide();
            }
        });
    }
    
    const tokenAddressInput = document.getElementById('token_address_input');
    const submitBtn = document.getElementById('submit_add_token_btn');
    const tokenInfoDisplay = document.getElementById('token_info_display');
    const tokenInfoContent = document.getElementById('token_info_content');
    
    // 代币地址输入验证和显示信息
    if (tokenAddressInput) {
        let debounceTimer;
        tokenAddressInput.addEventListener('input', async function() {
            clearTimeout(debounceTimer);
            const address = this.value.trim();
            
            if (!address) {
                tokenInfoDisplay.style.display = 'none';
                return;
            }
            
            // 验证地址格式
            if (!ethers.isAddress(address)) {
                tokenInfoDisplay.style.display = 'block';
                tokenInfoContent.innerHTML = '<span class="text-danger">无效的地址格式</span>';
                return;
            }
            
            // 延迟查询，避免频繁请求
            debounceTimer = setTimeout(async () => {
                try {
                    // 获取代币信息
                    const tokenInfo = await getTokenInfo(address);
                    tokenInfoDisplay.style.display = 'block';
                    tokenInfoContent.innerHTML = `
                        <div><strong>名称：</strong>${tokenInfo.name}</div>
                        <div><strong>符号：</strong>${tokenInfo.symbol}</div>
                        <div><strong>精度：</strong>${tokenInfo.decimals}</div>
                    `;
                } catch (error) {
                    tokenInfoDisplay.style.display = 'block';
                    tokenInfoContent.innerHTML = '<span class="text-warning">无法获取代币信息，请确认地址是否正确</span>';
                }
            }, 500);
        });
    }
    
    // 提交按钮事件
    if (submitBtn) {
        submitBtn.addEventListener('click', async function() {
            await submitAddToken();
        });
    }
    
    // 监听模态框关闭事件，清空表单
    const addTokenModal = document.getElementById('add_token_modal');
    if (addTokenModal) {
        addTokenModal.addEventListener('hidden.bs.modal', function() {
            // 清空表单
            if (tokenAddressInput) {
                tokenAddressInput.value = '';
            }
            // 隐藏代币信息显示
            if (tokenInfoDisplay) {
                tokenInfoDisplay.style.display = 'none';
            }
            // 清空代币信息内容
            if (tokenInfoContent) {
                tokenInfoContent.innerHTML = '';
            }
        });
    }
}

// 提交添加代币
async function submitAddToken() {
    try {
        // 检查是否已连接钱包
        const userAddress = sessionStorage.getItem('userAddress');
        const connectType = sessionStorage.getItem('connectWallet');
        
        if (!userAddress || !connectType) {
            alert('请先连接钱包');
            return;
        }
        
        // 获取表单数据
        const tokenAddress = document.getElementById('token_address_input').value.trim();
        
        // 验证输入
        if (!tokenAddress) {
            alert('请输入代币合约地址');
            return;
        }
        
        if (!ethers.isAddress(tokenAddress)) {
            alert('代币地址格式无效');
            return;
        }
        
        // 检查代币是否已经添加
        const contract = await blockchainHelper.getOrderBookContract(false);
        const isAllowed = await contract.isTokenAllowed(tokenAddress);
        if (isAllowed) {
            alert('该代币已经在允许列表中');
            return;
        }
        
        // 禁用提交按钮，防止重复提交
        const submitBtn = document.getElementById('submit_add_token_btn');
        submitBtn.disabled = true;
        submitBtn.textContent = '处理中...';
        
        try {
            // 调用 addToken，同时转账 100 BTY
            alert('正在添加代币到允许列表并转账 100 BTY...');
            const addTokenTx = await blockchainHelper.addToken(tokenAddress);
            console.log('AddToken transaction submitted:', addTokenTx.hash);
            
            // 等待交易确认
            await addTokenTx.wait();
            console.log('AddToken transaction confirmed');
            alert('代币已成功添加到允许列表，100 BTY 已转账！');
            
            // 关闭模态框
            const modal = bootstrap.Modal.getInstance(document.getElementById('add_token_modal'));
            if (modal) {
                modal.hide();
            }
            
            // 清空表单
            document.getElementById('token_address_input').value = '';
            document.getElementById('token_info_display').style.display = 'none';
            
            // 刷新代币列表和订单簿
            await initTokenInfo();
            const currentTokenAddress = localStorage.getItem('lastSelectedToken');
            if (currentTokenAddress) {
                await populateOrderBook(currentTokenAddress);
            }
            
        } catch (error) {
            console.error('Error in addToken or transfer:', error);
            alert('操作失败: ' + error.message);
        } finally {
            // 恢复提交按钮
            submitBtn.disabled = false;
            submitBtn.textContent = '确认添加';
        }
        
    } catch (error) {
        console.error('Error submitting add token:', error);
        alert('添加代币失败: ' + error.message);
    }
}

// 页面加载完成后初始化
async function initializePage() {
    // 记录开始时间
    const startTime = performance.now();
    console.log('页面加载开始时间:', startTime);
    
    try {
        // 初始化区块链连接
        updateLoadingStatus('正在初始化页面...', '准备连接区块链网络...');
        await initBlockchainHelpers();
    
    // 初始化token信息
    updateLoadingStatus('正在初始化页面...', '获取交易代币列表...');
    await initTokenInfo();
    
    // 检查登录状态并更新UI
    updateLoadingStatus('正在初始化页面...', '检查登录状态...');
    const userAddress = sessionStorage.getItem('userAddress');
    const connectType = sessionStorage.getItem('connectWallet');
    
    if (userAddress && connectType) {
            console.log('User is already connected:', {address: userAddress, type: connectType});
            showLoggedInUI();
            // 显示断开钱包按钮
            const disconnectBtn = document.getElementById('disconnect_wallet');
            if (disconnectBtn) {
                disconnectBtn.style.display = 'block';
            }
        } else {
            showLoggedOutUI();
            // 隐藏断开钱包按钮
            const disconnectBtn = document.getElementById('disconnect_wallet');
            if (disconnectBtn) {
                disconnectBtn.style.display = 'none';
            }
        }
    
    // 初始化页面内容
    updateLoadingStatus('正在初始化页面...', '加载交易历史...');
    initPage();
    
    // 初始化订单创建模态框
    updateLoadingStatus('正在初始化页面...', '准备订单创建功能...');
    initCreateOrderModal();
    
    // 初始化添加代币模态框
    updateLoadingStatus('正在初始化页面...', '准备添加代币功能...');
    initAddTokenModal();
    
    // 启动订单簿事件监听
    updateLoadingStatus('正在初始化页面...', '启动订单簿事件监听...');
    await startOrderBookEventListener();
    
    // 初始化订单类型标签状态
    updateLoadingStatus('正在初始化页面...', '完成最后的准备工作...');
    switchOrderType(currentOrderType);
    
    // 添加disconnect_wallet按钮事件监听
    const disconnectBtn = document.getElementById('disconnect_wallet');
    if (disconnectBtn) {
        disconnectBtn.addEventListener('click', async function() {
            try {
                console.log('Disconnect wallet clicked');
                
                // 根据连接类型调用不同的断开连接方法
                const connectType = sessionStorage.getItem("connectWallet");
                console.log('Current connect type:', connectType);
                
                if(connectType === "WalletConnect"){
                    // 如果使用WalletConnect，需要先获取walletConnectHelper实例
                    const {WalletConnectHelper} = await import('./walletConnect.js');
                    const walletConnectHelper = new WalletConnectHelper();
                    await walletConnectHelper.disconnectWallet();
                } else {
                    // 否则使用blockchainHelper
                    await blockchainHelper.disconnectWallet();
                }
                
                alert("钱包已断开连接");
                location.reload();
            } catch (error) {
                console.error('Failed to disconnect wallet:', error);
                alert('断开钱包失败: ' + error.message);
            }
        });
        console.log('Added disconnect_wallet event listener');
    } else {
        console.warn('disconnect_wallet button not found');
    }
    
    // 添加代币选择事件监听
    const selectTokenEl = document.getElementById('select_token');
    if (selectTokenEl) {
        selectTokenEl.addEventListener('change', async function() {
            const selectedToken = this.value;
            const tokenInfo = tokenInfoMap.get(selectedToken);
            
            // 更新交易表单中的token符号
            const buySymbolEl = document.getElementById('buy_token_symbol');
            const sellSymbolEl = document.getElementById('sell_token_symbol');
            if (buySymbolEl) buySymbolEl.textContent = tokenInfo.symbol;
            if (sellSymbolEl) sellSymbolEl.textContent = tokenInfo.symbol;
            
            // 保存当前代币地址
            currentTokenAddress = selectedToken;
            localStorage.setItem('currentTokenAddress', selectedToken);
            
            // 实际应用中这里会根据选择的代币重新加载订单簿
            console.log(`Switching to token ${tokenInfo.symbol} (${selectedToken})...`);
            // 重新填充订单簿
            await populateOrderBook(selectedToken);
        });
        
        // 初始化交易表单中的token符号
        const initialToken = selectTokenEl.value;
        const initialTokenInfo = tokenInfoMap.get(initialToken);
        if (initialTokenInfo) {
            currentTokenAddress = initialToken;
            localStorage.setItem('currentTokenAddress', initialToken);
            const buySymbolEl = document.getElementById('buy_token_symbol');
            const sellSymbolEl = document.getElementById('sell_token_symbol');
            if (buySymbolEl) buySymbolEl.textContent = initialTokenInfo.symbol;
            if (sellSymbolEl) sellSymbolEl.textContent = initialTokenInfo.symbol;
        }
    }
    } catch (error) {
        console.error('Error during initialization:', error);
        updateLoadingStatus('初始化失败', '请刷新页面重试');
        setTimeout(hideLoading, 2000); // 显示错误信息2秒后隐藏
    } finally {
        // 记录结束时间并计算加载时间
        const endTime = performance.now();
        const loadTime = endTime - startTime;
        console.log('页面加载结束时间:', endTime);
        console.log('页面加载总时间:', loadTime.toFixed(2), '毫秒');
        
        // 所有初始化完成后隐藏加载进度条
        setTimeout(() => {
            hideLoading();
            console.log('加载完成，页面完全显示');
        }, 500); // 短暂延迟，让用户看到完成状态
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initializePage);
} else {
    // 页面已经加载完成
    initializePage();
}
